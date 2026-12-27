#!/usr/bin/env bash
set -euo pipefail

scripts_dir="$(cd "$(dirname "$0")" && pwd)"

# Apps first, database last
"$scripts_dir/ecs-down.sh"
"$scripts_dir/eks-down.sh"   # enable once the eks layer exists
"$scripts_dir/db-down.sh"
