terraform {
  required_providers {
    aws = {
      source = "hashicorp/aws"
    }
  }

  backend "s3" {
    bucket       = "pgai-tfstate-2af6ae9e"
    key          = "ecs/terraform.tfstate"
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
      Layer     = "ecs"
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

output "base_cluster_name" {
  value = data.terraform_remote_state.base.outputs.cluster_name
}

resource "aws_lb" "main" {
  name               = "${local.name}-alb"
  load_balancer_type = "application"
  internal           = false
  security_groups    = [data.terraform_remote_state.base.outputs.alb_security_group_id]
  subnets            = data.terraform_remote_state.base.outputs.public_subnet_ids
}

resource "aws_lb_target_group" "app" {
  name                 = "${local.name}-tg"
  port                 = 8000
  protocol             = "HTTP"
  target_type          = "ip"
  vpc_id               = data.terraform_remote_state.base.outputs.vpc_id
  deregistration_delay = 30

  health_check {
    path = "/health"
  }
}

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.main.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.app.arn
  }
}

output "alb_dns_name" {
  value = aws_lb.main.dns_name
}

resource "aws_ecs_service" "app" {
  name                              = "${local.name}-service"
  cluster                           = data.terraform_remote_state.base.outputs.cluster_name
  task_definition                   = data.terraform_remote_state.base.outputs.task_definition_arn
  desired_count                     = 1
  launch_type                       = "FARGATE"
  health_check_grace_period_seconds = 60

  network_configuration {
    subnets          = data.terraform_remote_state.base.outputs.public_subnet_ids
    security_groups  = [data.terraform_remote_state.base.outputs.task_security_group_id]
    assign_public_ip = true
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.app.arn
    container_name   = "app"
    container_port   = 8000
  }

  depends_on = [aws_lb_listener.http]

  lifecycle {
    ignore_changes = [task_definition]
  }
}