#!/bin/bash
# 첫 부팅 한 번: 스왑 2GB(t3.micro 메모리 1GB 보충) + 관측 전용 사용자(저널 읽기만).
set -euxo pipefail

if [ ! -f /swapfile ]; then
  dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo '/swapfile none swap defaults 0 0' >> /etc/fstab
fi

id orbit-observe >/dev/null 2>&1 || useradd -m -s /bin/bash -G systemd-journal orbit-observe
install -d -m 700 -o orbit-observe -g orbit-observe /home/orbit-observe/.ssh
echo '${observe_pub}' > /home/orbit-observe/.ssh/authorized_keys
chown orbit-observe:orbit-observe /home/orbit-observe/.ssh/authorized_keys
chmod 600 /home/orbit-observe/.ssh/authorized_keys
