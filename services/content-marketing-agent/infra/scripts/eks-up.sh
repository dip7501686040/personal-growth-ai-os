#!/usr/bin/env bash
set -euo pipefail

scripts_dir="$(cd "$(dirname "$0")" && pwd)"
export AWS_PROFILE=pgai
cluster=tf-pgai-eks

# 1. The database must be up before the app (no-op if it already is)
"$scripts_dir/db-up.sh"

# 2. Bring the eks layer up (cluster, Fargate, NAT, IAM)
cd "$scripts_dir/../eks"
terraform init -input=false
terraform apply

# 3. Point kubectl at the new cluster
aws eks update-kubeconfig --name "$cluster" --alias "$cluster" >/dev/null

# 4. Install the AWS Load Balancer Controller (needs the IRSA role from step 2)
helm repo add eks https://aws.github.io/eks-charts --force-update >/dev/null
helm repo update >/dev/null
helm upgrade --install aws-load-balancer-controller eks/aws-load-balancer-controller \
  --kube-context "$cluster" \
  --version 3.8.0 \
  --namespace kube-system \
  --set clusterName="$cluster" \
  --set region=ap-south-1 \
  --set vpcId="$(terraform -chdir=../base output -raw vpc_id)" \
  --set replicaCount=1 \
  --set keepTLSSecret=true \
  --set serviceAccount.name=aws-load-balancer-controller \
  --set "serviceAccount.annotations.eks\.amazonaws\.com/role-arn=$(terraform output -raw lbc_role_arn)"

kubectl --context "$cluster" -n kube-system rollout status deploy/aws-load-balancer-controller --timeout=300s


# 5. App secret from Secrets Manager (safe to re-run)
get_secret() {
  aws secretsmanager get-secret-value --secret-id "tf-pgai/$1" --query SecretString --output text
}
db_url=$(get_secret DATABASE_URL)
gemini_key=$(get_secret GEMINI_API_KEY)
kubectl --context "$cluster" create secret generic doc-rag-env \
  --from-literal=DATABASE_URL="$db_url" \
  --from-literal=GEMINI_API_KEY="$gemini_key" \
  --dry-run=client -o yaml | kubectl --context "$cluster" apply -f -

# 6. Image: the newest one in ECR
repo_url=$(terraform -chdir=../base output -raw ecr_repository_url)
tag=$(aws ecr describe-images --repository-name content-marketing-agent \
  --query 'sort_by(imageDetails,&imagePushedAt)[-1].imageTags[0]' --output text)
if [ -z "$tag" ] || [ "$tag" = "None" ]; then
  echo "No image in ECR. Push one first." >&2
  exit 1
fi
echo "Deploying image tag: $tag"

# 7. Deploy the app and wait for it
k8s_dir="$scripts_dir/../../k8s"
sed -e "s|__IMAGE__|${repo_url}:${tag}|" \
    -e "s|__GEMINI_MODEL__|$(terraform -chdir=../base output -raw gemini_model)|" \
    "$k8s_dir/content-marketing-agent.yaml" | kubectl --context "$cluster" apply -f -
kubectl --context "$cluster" rollout status deploy/content-marketing-agent --timeout=300s

# 8. Expose it: the controller turns the Ingress into an ALB
kubectl --context "$cluster" apply -f "$k8s_dir/ingress.yaml"
alb_host=""
for _ in $(seq 1 30); do
  alb_host=$(kubectl --context "$cluster" get ingress content-marketing-agent \
    -o jsonpath='{.status.loadBalancer.ingress[0].hostname}')
  if [ -n "$alb_host" ]; then break; fi
  sleep 10
done
if [ -z "$alb_host" ]; then
  echo "The ALB did not appear in 5 minutes. Check: kubectl describe ingress content-marketing-agent" >&2
  exit 1
fi
echo "App URL: http://$alb_host  (give the ALB a minute to register targets)"