terraform {
  required_providers {
    aws = {
      source = "hashicorp/aws"
    }
  }

  backend "s3" {
    bucket       = "pgai-tfstate-2af6ae9e"
    key          = "daily/terraform.tfstate"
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
      Layer     = "daily"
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

  depends_on = [aws_lb_listener.http, aws_db_instance.main]

  lifecycle {
    ignore_changes = [task_definition]
  }
}