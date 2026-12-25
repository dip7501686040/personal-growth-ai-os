#!/usr/bin/env bash
set -euo pipefail

export AWS_PROFILE=pgai
cd "$(dirname "$0")/../daily"

# 1. Make sure the SSO login is still valid
if ! aws sts get-caller-identity >/dev/null 2>&1; then
  aws sso login
fi

# 2. Database password from the macOS Keychain (never printed)
TF_VAR_db_password=$(security find-generic-password -a "$USER" -s pgai-db-password -w)
export TF_VAR_db_password

# 3. Restore from a snapshot if one exists, otherwise create an empty database
snapshots=$(aws rds describe-db-snapshots \
  --db-instance-identifier tf-pgai-db \
  --snapshot-type manual \
  --query 'length(DBSnapshots)' --output text)

if [ "$snapshots" -gt 0 ]; then
  export TF_VAR_restore_from_latest=true
  echo "Snapshot found: restoring the database from the newest one."
else
  export TF_VAR_restore_from_latest=false
  echo "No snapshot found: creating an empty database."
fi

# 4. Bring the daily layer up
terraform init -input=false
terraform apply

echo "App URL: http://$(terraform output -raw alb_dns_name)"