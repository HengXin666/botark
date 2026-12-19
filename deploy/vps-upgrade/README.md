# VPS 上按请求升级 BotArk

VPS 上的 hxoad (Agent 经 hxoa 进 VPS 的唯一通道) 以普通用户跑, 带 `NoNewPrivileges`, 用不了 sudo, 也碰不到 docker; `/opt/botark` 只有 root 能进。这里给一条最小授权的路: Agent 只能请求 "升到某个已发布的 tag", 真正干活的是 root 的一次性服务。

装一次 (root, 在 VPS 上; 用本目录所在提交的源码, 不依赖 `/opt/botark` 已有的版本):

```bash
curl -fsSL https://github.com/HengXin666/botark/archive/<提交>.tar.gz | tar xz -C /tmp
sudo bash /tmp/botark-<提交>/deploy/vps-upgrade/install.sh loli
```

重复跑结果相同。之后从主人本机 (或任何连到 VPS hxoad 的 hxoa):

```bash
HXOA_PROFILE=vps hxoa exec 'echo v1.8.6 > ~/.botark-upgrade/request'
HXOA_PROFILE=vps hxoa exec 'sleep 240; tail -20 /var/log/botark-upgrade.log; curl -s 127.0.0.1:29178/api/v1/health'
```

`botark-upgrade` 做的事:

- 只收一行 `vX.Y.Z` (正则 `^v[0-9]+\.[0-9]+\.[0-9]+$`) 且 GitHub 上确有这个 tag; 请求文件不跟符号链接, 最多读 32 字节, 5 秒超时, 读完即删, 内容不合格式时不回显, 也从不当命令执行。
- 已经是这个版本就只记一行 "跳过"。
- 备份 `deploy/.env`, `/data` 数据卷 (tar, BotArk 在跑时数据会变, tar 的 "文件读时有变" 退出码 1 不算失败) 和当前镜像 (`botark-web:before-<时间>`) 到 `/var/backups/botark` (只有 root 可读)。
- `git checkout` 到 tag 后 `docker compose up -d --build`; 5 分钟内 `/api/v1/health` 的版本对上才算成, 否则换回旧镜像和旧提交。
- 每一步写 `/var/log/botark-upgrade.log` (所有人可读), Agent 不用 root 就能看结果。

文件: `botark-upgrade.sh` (装到 `/usr/local/sbin/botark-upgrade`), `botark-upgrade.path` / `botark-upgrade.service` (systemd, 路径里的用户由 `install.sh` 换掉), `install.sh`。
