#!/usr/bin/env bash
set -euo pipefail

scripts_dir="$(cd "$(dirname "$0")" && pwd)"

# 1. The database must be up before the app (no-op if it already is)
"$scripts_dir/db-up.sh"

# 2. Bring the ecs layer up
export AWS_PROFILE=pgai
cd "$scripts_dir/../ecs"
terraform init -input=false
terraform apply

echo "App URL: http://$(terraform output -raw alb_dns_name)"