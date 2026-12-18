# ── Bedrock access for backend + mem0 via EKS Pod Identity (added 2026-12-18) ──
# Replaces the static AWS access keys that used to live in app-secrets.

data "aws_iam_policy_document" "bedrock_invoke_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole", "sts:TagSession"]
    principals {
      type        = "Service"
      identifiers = ["pods.eks.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_iam_role" "bedrock_invoke" {
  name               = "${local.name_prefix}-bedrock-invoke"
  description        = "Bedrock invoke for agentic-mesh backend and mem0 (EKS Pod Identity)"
  assume_role_policy = data.aws_iam_policy_document.bedrock_invoke_assume.json
  # Project / Environment / ManagedBy come from the provider default_tags
  # (IAM tag keys are case-insensitive, so a lowercase "project" here would
  # fight the default "Project" tag forever).
  tags = {
    created-by = "manual-2026-12-18"
  }
}

data "aws_iam_policy_document" "bedrock_invoke" {
  statement {
    sid     = "InvokeBedrockModels"
    effect  = "Allow"
    actions = ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"]
    resources = [
      "arn:aws:bedrock:*::foundation-model/*",
      "arn:aws:bedrock:*:${data.aws_caller_identity.current.account_id}:inference-profile/*",
    ]
  }
}

resource "aws_iam_role_policy" "bedrock_invoke" {
  name   = "bedrock-invoke"
  role   = aws_iam_role.bedrock_invoke.id
  policy = data.aws_iam_policy_document.bedrock_invoke.json
}

resource "aws_eks_pod_identity_association" "bedrock" {
  for_each        = toset(["backend-mcp-manager", "mem0"])
  cluster_name    = aws_eks_cluster.main.name
  namespace       = "agentic-mesh"
  service_account = each.value
  role_arn        = aws_iam_role.bedrock_invoke.arn
}
