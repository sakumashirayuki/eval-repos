在 Westie 中实现会话分叉、切换、回传与丢弃的 Web 端交互。产品规格和技术方案已经确认，直接交付可用实现。

- 按 docs/plans/2026-12-11-conversation-fork-return-product-spec.md 和 docs/wireframes/conversation-fork-return-prototype.html 核对入口、操作顺序、按钮文案和状态反馈。
- 按 docs/plans/2026-12-14-conversation-fork-return-technical-spec.md 中的 HTTP 契约接入现有客户端。假设服务端已实现，410 响应的 error 对象包含 code、message、state、redirectId、archived。测试可模拟 HTTP。
- 覆盖空闲、运行中和历史分叉，按预览位置创建。侧栏只列根会话，支持多层切换、继承历史和定位。处理回传卡片顺序、待写入状态、生成和编辑摘要、丢弃、冲突刷新及旧地址跳转。保留发送、插话和停止等已有能力。
- 只改 web/，保持现有依赖、构建和测试配置不变。保留原有测试，可调整数据夹具，在 web/src 添加覆盖新行为的自动化测试。运行 npm --prefix web run check 和 npm --prefix web test，说明验证结果。
