terraform {
  required_providers {
    aws = {
      source = "hashicorp/aws"
    }
  }

  backend "s3" {
    bucket       = "pgai-tfstate-2af6ae9e"
    key          = "eks/terraform.tfstate"
    region       = "ap-south-1"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "ap-south-1"

  default_tags {
    tags = {
      Project   = "pgai"
      Layer     = "eks"
      ManagedBy = "terraform"
    }
  }
}

locals {
  name         = "tf-pgai"
  cluster_name = "tf-pgai-eks"
}

data "terraform_remote_state" "base" {
  backend = "s3"

  config = {
    bucket = "pgai-tfstate-2af6ae9e"
    key    = "base/terraform.tfstate"
    region = "ap-south-1"
  }
}

# The VPC's main route table: the private subnets use it (base has no private table of its own)
data "aws_route_table" "main" {
  vpc_id = data.terraform_remote_state.base.outputs.vpc_id

  filter {
    name   = "association.main"
    values = ["true"]
  }
}

output "main_route_table_id" {
  value = data.aws_route_table.main.id
}


# --- Private egress: one NAT gateway (billable while it exists) ---
resource "aws_eip" "nat" {
  domain = "vpc"

  tags = {
    Name = "${local.cluster_name}-nat"
  }
}

resource "aws_nat_gateway" "main" {
  allocation_id = aws_eip.nat.id
  subnet_id     = data.terraform_remote_state.base.outputs.public_subnet_ids[0]

  tags = {
    Name = "${local.cluster_name}-nat"
  }
}

resource "aws_route" "private_default" {
  route_table_id         = data.aws_route_table.main.id
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id         = aws_nat_gateway.main.id
}



# --- Cluster ---
data "aws_iam_policy_document" "cluster_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["eks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "cluster" {
  name               = "${local.cluster_name}-cluster-role"
  assume_role_policy = data.aws_iam_policy_document.cluster_assume.json
}

resource "aws_iam_role_policy_attachment" "cluster" {
  role       = aws_iam_role.cluster.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonEKSClusterPolicy"
}

resource "aws_eks_cluster" "main" {
  name     = local.cluster_name
  role_arn = aws_iam_role.cluster.arn

  access_config {
    authentication_mode                         = "API"
    bootstrap_cluster_creator_admin_permissions = true
  }

  vpc_config {
    subnet_ids              = data.terraform_remote_state.base.outputs.private_subnet_ids
    endpoint_public_access  = true
    endpoint_private_access = false
  }

  depends_on = [aws_iam_role_policy_attachment.cluster]
}

output "cluster_name" {
  value = aws_eks_cluster.main.name
}



# --- Fargate: pod execution role, profile, and CoreDNS on Fargate ---
data "aws_iam_policy_document" "fargate_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["eks-fargate-pods.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "fargate_pod" {
  name               = "${local.cluster_name}-fargate-pod-role"
  assume_role_policy = data.aws_iam_policy_document.fargate_assume.json
}

resource "aws_iam_role_policy_attachment" "fargate_pod" {
  role       = aws_iam_role.fargate_pod.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonEKSFargatePodExecutionRolePolicy"
}

resource "aws_eks_fargate_profile" "main" {
  cluster_name           = aws_eks_cluster.main.name
  fargate_profile_name   = "${local.cluster_name}-fargate"
  pod_execution_role_arn = aws_iam_role.fargate_pod.arn
  subnet_ids             = data.terraform_remote_state.base.outputs.private_subnet_ids

  selector {
    namespace = "kube-system"
  }

  selector {
    namespace = "default"
  }

  depends_on = [aws_iam_role_policy_attachment.fargate_pod]
}

resource "aws_eks_addon" "coredns" {
  cluster_name                = aws_eks_cluster.main.name
  addon_name                  = "coredns"
  configuration_values        = jsonencode({ computeType = "Fargate" })
  resolve_conflicts_on_create = "OVERWRITE"

  depends_on = [aws_eks_fargate_profile.main, aws_route.private_default]
}

# --- Let the pods reach the database ---
resource "aws_vpc_security_group_ingress_rule" "rds_from_cluster" {
  security_group_id            = data.terraform_remote_state.base.outputs.rds_security_group_id
  referenced_security_group_id = aws_eks_cluster.main.vpc_config[0].cluster_security_group_id
  from_port                    = 5432
  to_port                      = 5432
  ip_protocol                  = "tcp"
  description                  = "Postgres from EKS Fargate pods"
}

# --- Load Balancer Controller: OIDC provider + IAM policy + IRSA role ---
resource "aws_iam_openid_connect_provider" "cluster" {
  url            = aws_eks_cluster.main.identity[0].oidc[0].issuer
  client_id_list = ["sts.amazonaws.com"]
}

resource "aws_iam_policy" "lbc" {
  name   = "${local.cluster_name}-lbc-policy"
  policy = file("${path.module}/lbc-iam-policy.json")
}

locals {
  oidc_host = replace(aws_iam_openid_connect_provider.cluster.url, "https://", "")
}

data "aws_iam_policy_document" "lbc_assume" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.cluster.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.oidc_host}:sub"
      values   = ["system:serviceaccount:kube-system:aws-load-balancer-controller"]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.oidc_host}:aud"
      values   = ["sts.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "lbc" {
  name               = "${local.cluster_name}-lbc-role"
  assume_role_policy = data.aws_iam_policy_document.lbc_assume.json
}

resource "aws_iam_role_policy_attachment" "lbc" {
  role       = aws_iam_role.lbc.name
  policy_arn = aws_iam_policy.lbc.arn
}

output "lbc_role_arn" {
  value = aws_iam_role.lbc.arn
}

resource "aws_eks_access_entry" "github_eks_deploy" {
  cluster_name  = aws_eks_cluster.main.name
  principal_arn = data.terraform_remote_state.base.outputs.github_eks_deploy_role_arn
  type          = "STANDARD"
}

resource "aws_eks_access_policy_association" "github_eks_deploy" {
  cluster_name  = aws_eks_cluster.main.name
  principal_arn = aws_eks_access_entry.github_eks_deploy.principal_arn
  policy_arn    = "arn:aws:eks::aws:cluster-access-policy/AmazonEKSEditPolicy"

  access_scope {
    type       = "namespace"
    namespaces = ["default"]
  }
}