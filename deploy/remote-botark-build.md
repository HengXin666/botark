# 远程 BotArk (VPS) 构建与更新流程

> 2026-12-20 整理。远程 BotArk = VPS 上的 `/opt/botark`（`deploy/docker-compose.yml` 的 `botark-web` 容器，宿主机回环 `127.0.0.1:29178`）。

## 现状（1.8.11）

- 上游：`origin/main` = `ec58401`（tag `v1.8.11`）。
- 本地 `main` = `origin/main` + 两笔本地 Muse 导入补丁（未 push 到 GitHub）：
  - `bf387dd feat(muse): import Muse registration credentials from the registration service`
  - `f19acb4 fix(muse): include Muse import accounts in workspace metadata hints`
- VPS `/opt/botark` 的 HEAD = `e87e958 feat(muse): reapply Muse import patch on 1.8.11`（压成的一笔），
  其工作树与本地 `main` 的 `f19acb4` 相同（tree `6b614bbe28f3de9adb6700318f6c2ff42e60b9e8`）。
- 健康检查：`curl -sS http://127.0.0.1:29178/api/v1/health` → `{"ok":true,"app":"botark","api":"v1","version":"1.8.11","auth":"bearer"}`

## 为什么每次升级后都要重放补丁

VPS 的自动升级（`deploy/vps-upgrade`）会 `git checkout` 到 GitHub tag 再 `docker compose up -d --build`；
本地 main 的两笔 Muse 补丁不在 origin 上，所以每次远程升级后 `/api/v1/accounts/muse-imports` 又变 404。
此时必须在同一个新 tag 上重放补丁并重建（不要回退版本）。

## 标准流程（每次远程更新后）

### 1. 本地同步并 rebase 补丁

```bash
cd /home/hx/Loli/code/botark
git fetch origin main --tags
git rebase origin/main          # 把 bf387dd、f19acb4 重放到新 tag 上
git log --oneline -3
npm run typecheck              # 必须通过
```

### 2. 生成补丁并送到 VPS

```bash
git diff origin/main..HEAD --binary | gzip -9 | base64 -w0 > /tmp/botark_<ver>_muse_patch.b64
```

把 base64 内容嵌进 python 脚本（在 VPS 上解压出 `/tmp/botark_<ver>_muse_patch.diff`），写 `/tmp/vps_apply_<ver>_cmd.txt` 后经唯一通道执行：

```bash
timeout 120 /home/hx/.local/bin/hx-pxy-exec < /tmp/vps_apply_<ver>_cmd.txt
```

VPS 上执行：

```bash
cd /opt/botark
git apply --check /tmp/botark_<ver>_muse_patch.diff
git apply /tmp/botark_<ver>_muse_patch.diff
git add -A
git -c user.name='hx-agent' -c user.email='hx-agent@local' commit --no-verify -m 'feat(muse): reapply Muse import patch on <ver>'
```

注意：base64 很长，不能靠 read 的逐行文本传（会被截断）；从 bash stdout 直接取完整内容。

### 3. 重建并确认

```bash
timeout 280 /home/hx/.local/bin/hx-pxy-exec 'cd /opt/botark && docker compose --env-file deploy/.env -f deploy/docker-compose.yml up -d --build'
timeout 60  /home/hx/.local/bin/hx-pxy-exec 'curl -sS --max-time 2 http://127.0.0.1:29178/api/v1/health'
```

期望 health 的 `version` == `<ver>`；再确认 `GET /api/v1/accounts/muse-imports` 恢复 200（不是 404）、`docker compose ps` 是 healthy。

### 4. 本地 AppImage（每次远程更新后）

同版本构建并安装到 `/home/hx/Apps/`：

- `npm run dist:linux`（= `npm run build` + electron-builder --linux）
- 取 `release/BotArk-<ver>-x86_64.AppImage`，复制为 `/home/hx/Apps/BotArk-<ver>-x86_64.AppImage`，chmod 755
- 更新 `/home/hx/Apps/BotArk.AppImage` 软链指向新文件
- 不要停止/重启用户正在运行的 BotArk 实例

## 关键点

- 唯一 VPS 入口：`hx-pxy-exec`（不要 ssh）
- 每次远程更新（tag 变了）都要重做上面全部步骤；补丁丢失的症状是 `/api/v1/accounts/muse-imports` 404。
