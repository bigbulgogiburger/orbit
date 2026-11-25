# Orbit 종단 시험(E2E) - EC2 한 대: 시범 앱 + Jenkins(127.0.0.1 전용).
# 끝나면 `terraform destroy` 로 전부 지운다. 비밀 열쇠는 ../.secrets 에만 있고 state 에는 공개 열쇠만 들어간다.

terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }
}

variable "region" {
  type    = string
  default = "ap-southeast-2"
}
variable "profile" {
  type    = string
  default = "orbit"
}
variable "my_ip" {
  description = "SSH·앱 포트를 열어 줄 이 맥의 공인 IP(/32)"
  type        = string
}

provider "aws" {
  region  = var.region
  profile = var.profile
  default_tags {
    tags = { Project = "orbit-e2e", ManagedBy = "terraform" }
  }
}

data "aws_ssm_parameter" "al2023" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64"
}

data "aws_vpc" "default" {
  default = true
}

resource "aws_key_pair" "admin" {
  key_name   = "orbit-e2e-admin"
  public_key = file("${path.module}/../.secrets/admin.pub")
}

resource "aws_security_group" "app" {
  name        = "orbit-e2e"
  description = "orbit-e2e: SSH and app port from one IP only"
  vpc_id      = data.aws_vpc.default.id

  ingress {
    description = "SSH"
    from_port   = 22
    to_port     = 22
    protocol    = "tcp"
    cidr_blocks = ["${var.my_ip}/32"]
  }
  ingress {
    description = "sample app"
    from_port   = 3000
    to_port     = 3000
    protocol    = "tcp"
    cidr_blocks = ["${var.my_ip}/32"]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_instance" "app" {
  ami                    = data.aws_ssm_parameter.al2023.value
  instance_type          = "t3.micro"
  key_name               = aws_key_pair.admin.key_name
  vpc_security_group_ids = [aws_security_group.app.id]

  metadata_options {
    http_tokens = "required"
  }
  root_block_device {
    volume_type = "gp3"
    volume_size = 16
    encrypted   = true
  }
  user_data = templatefile("${path.module}/user-data.sh", {
    observe_pub = trimspace(file("${path.module}/../.secrets/observe.pub"))
  })
  tags = { Name = "orbit-e2e" }
}

resource "aws_budgets_budget" "monthly" {
  name         = "orbit-e2e-monthly"
  budget_type  = "COST"
  limit_amount = "40"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"
}

output "public_ip" {
  value = aws_instance.app.public_ip
}
output "instance_id" {
  value = aws_instance.app.id
}
