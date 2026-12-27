#!/usr/bin/env bash
set -euo pipefail

export AWS_PROFILE=pgai
cd "$(dirname "$0")/../ecs"

# 1. Make sure the SSO login is still valid
if ! aws sts get-caller-identity >/dev/null 2>&1; then
  aws sso login
fi

# 2. Destroy the ecs layer (ALB, target group, listener, service). The db layer is untouched.
terraform init -input=false
terraform destroy

# 3. Show what is still running
echo "--- Still running ---"
echo "Load balancers: $(aws elbv2 describe-load-balancers --query 'LoadBalancers[].LoadBalancerName' --output text)"
echo "Fargate tasks:  $(aws ecs list-tasks --cluster tf-pgai-cluster --query 'length(taskArns)' --output text)"
echo "Databases:      $(aws rds describe-db-instances --query 'DBInstances[].DBInstanceIdentifier' --output text)"