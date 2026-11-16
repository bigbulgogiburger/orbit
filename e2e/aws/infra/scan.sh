#!/bin/bash
# 계정 전체(모든 리전)의 남은 자원 훑기 — 읽기만. 사용: AWS_PROFILE=orbit bash scan.sh  (macOS bash 3.2 호환)
set -u
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
echo "account $ACCOUNT"
show() { [ -n "$2" ] && printf '  %s: %s\n' "$1" "$2"; return 0; }
for r in $(aws ec2 describe-regions --query 'Regions[].RegionName' --output text); do
  out=$(
    show inst "$(aws ec2 describe-instances --region "$r" --filters Name=instance-state-name,Values=pending,running,stopping,stopped --query 'Reservations[].Instances[].[InstanceId,InstanceType,State.Name]' --output text 2>&1)"
    show vol "$(aws ec2 describe-volumes --region "$r" --query 'Volumes[].[VolumeId,Size,State]' --output text 2>&1)"
    show snap "$(aws ec2 describe-snapshots --region "$r" --owner-ids self --query 'Snapshots[].SnapshotId' --output text 2>&1)"
    show eip "$(aws ec2 describe-addresses --region "$r" --query 'Addresses[].PublicIp' --output text 2>&1)"
    show key "$(aws ec2 describe-key-pairs --region "$r" --query 'KeyPairs[].KeyName' --output text 2>&1)"
    show sg "$(aws ec2 describe-security-groups --region "$r" --query 'SecurityGroups[?GroupName!=`default`].[GroupId,GroupName]' --output text 2>&1)"
    show vpc "$(aws ec2 describe-vpcs --region "$r" --filters Name=is-default,Values=false --query 'Vpcs[].VpcId' --output text 2>&1)"
    show rds "$(aws rds describe-db-instances --region "$r" --query 'DBInstances[].[DBInstanceIdentifier,DBInstanceStatus]' --output text 2>&1)"
    show nat "$(aws ec2 describe-nat-gateways --region "$r" --filter Name=state,Values=available,pending --query 'NatGateways[].NatGatewayId' --output text 2>&1)"
    show lb "$(aws elbv2 describe-load-balancers --region "$r" --query 'LoadBalancers[].LoadBalancerName' --output text 2>&1)"
    show logs "$(aws logs describe-log-groups --region "$r" --query 'logGroups[].logGroupName' --output text 2>&1)"
    show tagged "$(aws resourcegroupstaggingapi get-resources --region "$r" --query 'ResourceTagMappingList[].ResourceARN' --output text 2>&1)"
  )
  [ -n "$out" ] && printf '== %s\n%s\n' "$r" "$out"
done
echo "== global"
echo "  iam users: $(aws iam list-users --query 'Users[].UserName' --output text 2>&1)"
echo "  iam roles(사람이 만든 것): $(aws iam list-roles --query 'Roles[?!starts_with(Path,`/aws-service-role/`) && !starts_with(Path,`/aws-reserved/`)].RoleName' --output text 2>&1)"
echo "  budgets: $(aws budgets describe-budgets --account-id "$ACCOUNT" --query 'Budgets[].BudgetName' --output text 2>&1)"
echo "  s3: $(aws s3api list-buckets --query 'Buckets[].Name' --output text 2>&1)"
echo SCAN_DONE
