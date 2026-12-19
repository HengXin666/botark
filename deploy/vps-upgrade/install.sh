#!/usr/bin/env bash
# 在 VPS 上以 root 跑一次: sudo bash deploy/vps-upgrade/install.sh [用户, 默认 loli]; 重复跑结果相同
set -euo pipefail
u=${1:-loli}
home=$(getent passwd "$u" | cut -d: -f6)
[ -n "$home" ] || { echo "没有用户 $u" >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
install -m 755 "$here/botark-upgrade.sh" /usr/local/sbin/botark-upgrade
sed "s#/home/loli/#$home/#" "$here/botark-upgrade.path" >/etc/systemd/system/botark-upgrade.path
sed "s#/home/loli/#$home/#" "$here/botark-upgrade.service" >/etc/systemd/system/botark-upgrade.service
chmod 644 /etc/systemd/system/botark-upgrade.path /etc/systemd/system/botark-upgrade.service
install -d -m 700 -o "$u" -g "$u" "$home/.botark-upgrade"
touch /var/log/botark-upgrade.log && chmod 644 /var/log/botark-upgrade.log
systemctl daemon-reload
systemctl enable --now botark-upgrade.path
echo "装好了: $u 写一行 vX.Y.Z 到 $home/.botark-upgrade/request 即升级, 结果看 /var/log/botark-upgrade.log"
