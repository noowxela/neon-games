# neon-games

两款在浏览器里玩的 3D 对战游戏，纯静态网页。

| 目录 | 游戏 | 玩法 |
| --- | --- | --- |
| `wall-rider/` | 光墙飞车 | 单人、双人同屏，或最多四部手机扫码加入 |
| `disc-duel/` | 弹碟对决 | 单人、双人同屏，或两部手机扫码加入 |

根目录的 `index.html` 是入口页，链接到两款游戏。

## 部署说明（给负责部署的人或 AI）

把整个目录原样发布即可。没有构建步骤，没有依赖要安装，没有环境变量，也没有后端。

- **构建命令**：留空
- **输出目录 / 发布目录**：仓库根目录（`.`）
- **框架预设**：无（Vercel 选 Other）
- **必须是 HTTPS**：手机联机用 WebRTC，请使用 HTTPS 网址
- **放在子路径也可以**：所有链接都是相对路径，例如 `https://<用户名>.github.io/neon-games/`
- **保留目录结尾的斜杠**：`/wall-rider/` 和 `/disc-duel/` 都要能打开各自的 `index.html`。如果 `/wall-rider` 不带斜杠也直接返回页面而不跳转，脚本的相对路径会失效。Vercel 请在 `vercel.json` 里保留 `"trailingSlash": true`（仓库已带）
- **不要**加单页应用的回退规则（把所有路径重写到根 `index.html`）
- 如果设置了内容安全策略（CSP），需要允许：内联脚本和内联样式、`https://fonts.googleapis.com`、`https://fonts.gstatic.com`、`https://0.peerjs.com`、`wss://0.peerjs.com`

常见平台：

- **GitHub Pages**：Settings → Pages → Deploy from a branch → `main` / `/ (root)`。`.nojekyll` 已经放好
- **Vercel / Netlify / Cloudflare Pages**：导入仓库，构建命令留空，发布目录填 `.`

请使用正式网址测试。有些平台的预览网址要登录才能打开，手机扫码后会被挡住。

## 部署后检查

1. 打开根网址，两张封面都能点进游戏。
2. 每款游戏的单人模式能开始，浏览器控制台没有报错。
3. 电脑上选手机模式，点进入，应出现二维码和四位房间号。
4. 手机扫码后，电脑上应马上显示“已扫码”。手机上点“加入房间”，电脑上应变成“已就绪”和延迟。
5. 光墙飞车里，玩家加入后电脑上应出现他的摩托；在手机上点“改装摩托”，电脑上应同步变化。
6. 在手机上开始对战，操作应同步到电脑画面。

第 3 步显示“连不上配对服务器”时，说明当前网络访问不到 `0.peerjs.com`。

## 手机联机的原理

二维码指向当前网址加 `#join-房间号`，所以换域名不用改代码。手机和电脑先通过 PeerJS 的公共服务器找到对方，之后通过 WebRTC 传输操作和画面状态。玩家不需要账号。

- 手机和电脑最好在同一个 Wi-Fi。有些公司、学校或访客网络禁止设备互连，会连不上。手机用移动网络时也可能连不上，因为 PeerJS 自带的中转（TURN）服务器目前没有响应。要让任何网络都能玩，需要自己的 TURN 服务，并写进下面的 `PEER_OPTIONS.config.iceServers`。
- 公共服务器是免费服务，不保证一直可用。要用自己的服务器，可以部署 [PeerServer](https://github.com/peers/peerjs-server)，并在两个游戏的 `peerjs.min.js` 之后加一行：

  ```html
  <script>self.PEER_OPTIONS={host:'peer.example.com',port:443,path:'/',secure:true}</script>
  ```

## 本地运行

```sh
python3 -m http.server 8000
```

打开 <http://localhost:8000>。用 `localhost` 打开时，二维码也指向 `localhost`，手机打不开；手机联机请用部署后的网址测试。

## 第三方代码

见 `THIRD_PARTY.md`。字体来自 Google Fonts。
