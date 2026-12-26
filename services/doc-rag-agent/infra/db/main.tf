terraform {
  required_providers {
    aws = {
      source = "hashicorp/aws"
    }
  }

  backend "s3" {
    bucket       = "pgai-tfstate-2af6ae9e"
    key          = "db/terraform.tfstate"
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
      Layer     = "db"
      ManagedBy = "terraform"
    }
  }
}

locals {
  name = "tf-pgai"
}

data "terraform_remote_state" "base" {
  backend = "s3"

  config = {
    bucket = "pgai-tfstate-2af6ae9e"
    key    = "base/terraform.tfstate"
    region = "ap-south-1"
  }
}

data "aws_db_snapshot" "latest" {
  count = var.restore_from_latest ? 1 : 0

  db_instance_identifier = "${local.name}-db"
  snapshot_type          = "manual"
  most_recent            = true
}

resource "aws_db_instance" "main" {
  identifier        = "${local.name}-db"
  engine            = "postgres"
  engine_version    = "17"
  instance_class    = "db.t4g.micro"
  allocated_storage = 20
  storage_type      = "gp3"
  storage_encrypted = true

  snapshot_identifier = var.restore_from_latest ? data.aws_db_snapshot.latest[0].id : null
  db_name             = var.restore_from_latest ? null : "doc_rag_agent_db"
  username            = var.restore_from_latest ? null : "docrag_admin"
  password_wo         = var.db_password
  password_wo_version = 1

  db_subnet_group_name   = data.terraform_remote_state.base.outputs.db_subnet_group_name
  vpc_security_group_ids = [data.terraform_remote_state.base.outputs.rds_security_group_id]
  publicly_accessible    = false
  multi_az               = false

  skip_final_snapshot       = false
  final_snapshot_identifier = "${local.name}-db-final-${formatdate("YYYYMMDDhhmmss", timestamp())}"

  lifecycle {
    ignore_changes = [final_snapshot_identifier, snapshot_identifier]
  }
}

output "db_endpoint" {
  value = aws_db_instance.main.address
}