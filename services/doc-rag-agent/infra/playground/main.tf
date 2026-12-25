terraform {
  required_providers {
    aws = {
      source = "hashicorp/aws"
    }
  }
  backend "s3" {
    bucket       = "pgai-tfstate-2af6ae9e"
    key          = "playground/terraform.tfstate"
    region       = "ap-south-1"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "ap-south-1"
}

data "aws_caller_identity" "current" {}

output "using_sso_role" {
  value = strcontains(data.aws_caller_identity.current.arn, "AWSReservedSSO_pgai-terraform-admin")
}