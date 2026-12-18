# ── Region & Networking ─────────────────────────────
variable "aws_region" {
  description = "AWS region"
  type        = string
  default     = "us-west-2"
}

variable "vpc_id" {
  description = "Existing VPC ID"
  type        = string
}

variable "private_subnet_ids" {
  description = "Private subnet IDs for EKS nodes, RDS, ElastiCache, OpenSearch"
  type        = list(string)
}

variable "public_subnet_ids" {
  description = "Public subnet IDs for ALB"
  type        = list(string)
}

# ── Naming ──────────────────────────────────────────
variable "project_name" {
  description = "Project name prefix for all resources"
  type        = string
  default     = "agentic-mesh"
}

variable "environment" {
  description = "Environment name"
  type        = string
  default     = "dev"
}

locals {
  name_prefix = "${var.project_name}-${var.environment}"
  common_tags = {
    Project     = var.project_name
    Environment = var.environment
    ManagedBy   = "terraform"
  }
}

# ── EKS ─────────────────────────────────────────────
variable "eks_cluster_version" {
  description = "EKS Kubernetes version (cluster and nodes were upgraded to 1.36 on 2026-12-17/18)"
  type        = string
  default     = "1.36"
}

variable "deployer_principal_arn" {
  description = <<-EOT
    IAM principal granted cluster-admin by the "deployer" access entry. Pin this
    (e.g. arn:aws:iam::<acct>:user/<name>) — when empty it falls back to whoever runs
    terraform, and an SSO session would resolve to an sts:assumed-role ARN, which
    is not a valid access-entry principal and would replace the existing entry.
  EOT
  type        = string
  default     = ""
}

variable "sso_admin_role_arn" {
  description = "Optional IAM Identity Center role (full IAM role ARN incl. aws-reserved path) granted cluster-admin"
  type        = string
  default     = ""
}

variable "eks_node_instance_type" {
  description = "EC2 instance type for EKS managed node group"
  type        = string
  default     = "t3.medium"
}

variable "eks_node_desired_size" {
  description = "Desired number of EKS nodes"
  type        = number
  default     = 2
}

variable "eks_node_min_size" {
  description = "Minimum number of EKS nodes"
  type        = number
  default     = 2
}

variable "eks_node_max_size" {
  description = "Maximum number of EKS nodes"
  type        = number
  default     = 3
}

variable "eks_node_disk_size" {
  description = "Disk size in GB for EKS nodes"
  type        = number
  default     = 30
}

# ── RDS ─────────────────────────────────────────────
variable "rds_instance_class" {
  description = "RDS instance class"
  type        = string
  default     = "db.t4g.micro"
}

variable "rds_allocated_storage" {
  description = "RDS allocated storage in GB"
  type        = number
  default     = 20
}

variable "rds_db_name" {
  description = "Initial database name"
  type        = string
  default     = "agentic_mesh"
}

variable "rds_username" {
  description = "RDS master username"
  type        = string
  default     = "postgres"
}

# ── ElastiCache ─────────────────────────────────────
variable "redis_node_type" {
  description = "ElastiCache Redis node type"
  type        = string
  default     = "cache.t4g.micro"
}

# ── OpenSearch ──────────────────────────────────────
variable "opensearch_instance_type" {
  description = "OpenSearch instance type"
  type        = string
  default     = "t3.small.search"
}

variable "opensearch_volume_size" {
  description = "OpenSearch EBS volume size in GB"
  type        = number
  default     = 10
}
