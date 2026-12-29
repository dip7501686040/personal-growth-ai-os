resource "aws_iam_role" "github_eks_deploy" {
    name = "${local.name}-github-eks-deploy"
    assume_role_policy = data.aws_iam_policy_document.github_trust.json
}

data "aws_iam_policy_document" "github_eks_deploy" {
    statement {
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }
  statement {
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:InitiateLayerUpload",
      "ecr:UploadLayerPart",
      "ecr:CompleteLayerUpload",
      "ecr:PutImage",
    ]
    resources = [aws_ecr_repository.app.arn]
  }

  statement {
    actions   = ["eks:DescribeCluster"]
    resources = ["arn:aws:eks:ap-south-1:${data.aws_caller_identity.current.account_id}:cluster/tf-pgai-eks"]
  }
}

resource "aws_iam_role_policy" "github_eks_deploy" {
  name   = "push-ecr-and-reach-eks"
  role   = aws_iam_role.github_eks_deploy.id
  policy = data.aws_iam_policy_document.github_eks_deploy.json
}

output "github_eks_deploy_role_arn" {
  value = aws_iam_role.github_eks_deploy.arn
}