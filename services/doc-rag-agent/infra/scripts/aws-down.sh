#!/usr/bin/env bash
set -euo pipefail

export AWS_PROFILE=pgai
cd "$(dirname "$0")/../daily"

# 1. Make sure the SSO login is still valid
if ! aws sts get-caller-identity >/dev/null 2>&1; then
  aws sso login
fi

# 2. Terraform needs the password variable even to destroy
TF_VAR_db_password=$(security find-generic-password -a "$USER" -s pgai-db-password -w)
export TF_VAR_db_password

# 3. Destroy the daily layer (the database takes a final snapshot first)
terraform destroy

# 4. Keep only the newest snapshot, and only once it is available
newest=$(aws rds describe-db-snapshots \
  --db-instance-identifier tf-pgai-db \
  --snapshot-type manual \
  --query 'reverse(sort_by(DBSnapshots,&SnapshotCreateTime))[0].DBSnapshotIdentifier' \
  --output text)

if [ -n "$newest" ] && [ "$newest" != "None" ]; then
  echo "Waiting for snapshot $newest to be available..."
  aws rds wait db-snapshot-available --db-snapshot-identifier "$newest"

  older=$(aws rds describe-db-snapshots \
    --db-instance-identifier tf-pgai-db \
    --snapshot-type manual \
    --query 'reverse(sort_by(DBSnapshots,&SnapshotCreateTime))[1:].DBSnapshotIdentifier' \
    --output text)

  for snap in $older; do
    echo "Deleting older snapshot $snap"
    aws rds delete-db-snapshot --db-snapshot-identifier "$snap" >/dev/null
  done
  echo "Kept snapshot: $newest"
else
  echo "No snapshots found."
fi

# 5. Show anything billable that is still running
echo "--- Still running ---"
echo "Databases:      $(aws rds describe-db-instances --query 'DBInstances[].DBInstanceIdentifier' --output text)"
echo "Load balancers: $(aws elbv2 describe-load-balancers --query 'LoadBalancers[].LoadBalancerName' --output text)"
echo "Fargate tasks:  $(aws ecs list-tasks --cluster tf-pgai-cluster --query 'length(taskArns)' --output text)"