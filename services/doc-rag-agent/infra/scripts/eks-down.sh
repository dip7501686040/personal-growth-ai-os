#!/usr/bin/env bash
set -euo pipefail

scripts_dir="$(cd "$(dirname "$0")" && pwd)"
export AWS_PROFILE=pgai
cluster=tf-pgai-eks
k8s_dir="$scripts_dir/../../k8s"

# 1. Make sure the SSO login is still valid
if ! aws sts get-caller-identity >/dev/null 2>&1; then
  aws sso login
fi

# 2. If the cluster exists, remove the Ingress first and let the controller delete the ALB.
#    An ALB left behind keeps billing and blocks the VPC from being cleaned up.
if aws eks describe-cluster --name "$cluster" >/dev/null 2>&1; then
  aws eks update-kubeconfig --name "$cluster" --alias "$cluster" >/dev/null
  echo "Deleting the Ingress (the controller removes the ALB)..."
  kubectl --context "$cluster" delete -f "$k8s_dir/ingress.yaml" --ignore-not-found --wait --timeout=300s

  # Safety net: wait until no load balancer or security group made by the controller is left
  for _ in $(seq 1 30); do
    albs=$(aws resourcegroupstaggingapi get-resources \
      --tag-filters "Key=elbv2.k8s.aws/cluster,Values=$cluster" \
      --resource-type-filters elasticloadbalancing:loadbalancer \
      --query 'length(ResourceTagMappingList)' --output text)
    sgs=$(aws ec2 describe-security-groups \
      --filters "Name=tag:elbv2.k8s.aws/cluster,Values=$cluster" \
      --query 'length(SecurityGroups)' --output text)
    if [ "$albs" = "0" ] && [ "$sgs" = "0" ]; then break; fi
    echo "Waiting for the controller to clean up (ALBs: $albs, security groups: $sgs)..."
    sleep 10
  done
  if [ "$albs" != "0" ] || [ "$sgs" != "0" ]; then
    echo "Controller leftovers remain (ALBs: $albs, security groups: $sgs). Not destroying the cluster." >&2
    exit 1
  fi
else
  echo "No cluster found: skipping the Kubernetes cleanup."
fi

# 3. Destroy the eks layer (cluster, Fargate, NAT, IAM). The db layer is untouched.
cd "$scripts_dir/../eks"
terraform init -input=false
terraform destroy

# 4. Forget the dead kubectl context
kubectl config delete-context "$cluster" >/dev/null 2>&1 || true

# 5. Show what is still running
echo "--- Still running ---"
echo "EKS clusters:   $(aws eks list-clusters --query 'clusters' --output text)"
echo "NAT gateways:   $(aws ec2 describe-nat-gateways --filter Name=state,Values=available,pending --query 'NatGateways[].NatGatewayId' --output text)"
echo "Load balancers: $(aws elbv2 describe-load-balancers --query 'LoadBalancers[].LoadBalancerName' --output text)"
echo "Databases:      $(aws rds describe-db-instances --query 'DBInstances[].DBInstanceIdentifier' --output text)"
