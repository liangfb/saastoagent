# One-time adoption of resources created by hand on 2026-12-16/18 while
# repairing the test environment. After a successful `terraform apply` these
# blocks are no-ops and can be deleted.

import {
  to = aws_eks_access_entry.sso_admin[0]
  id = "${local.name_prefix}:${var.sso_admin_role_arn}"
}

import {
  to = aws_eks_access_policy_association.sso_admin[0]
  id = "${local.name_prefix}#${var.sso_admin_role_arn}#arn:aws:eks::aws:cluster-access-policy/AmazonEKSClusterAdminPolicy"
}

import {
  to = aws_eks_addon.pod_identity_agent
  id = "${local.name_prefix}:eks-pod-identity-agent"
}

import {
  to = aws_iam_role.bedrock_invoke
  id = "${local.name_prefix}-bedrock-invoke"
}

import {
  to = aws_iam_role_policy.bedrock_invoke
  id = "${local.name_prefix}-bedrock-invoke:bedrock-invoke"
}

import {
  to = aws_eks_pod_identity_association.bedrock["backend-mcp-manager"]
  id = "${local.name_prefix},a-jnczlsuda2ze23y3h"
}

import {
  to = aws_eks_pod_identity_association.bedrock["mem0"]
  id = "${local.name_prefix},a-lhnczjjotipp0eumf"
}

import {
  to = aws_vpc_security_group_ingress_rule.alb_http_from_cloudfront
  id = "sgr-07ed01d9ac0079cc0"
}
