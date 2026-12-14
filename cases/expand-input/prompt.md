以下是已确认的开发计划。

## 计划：支持展开输入框（增加输入高度）

### 现状
- 输入框组件在 `web/src/components/ConversationComposer.tsx`，目前是固定 `rows={2}` 的 `<textarea>`，且 `resize-none` 禁止拖拽拉伸。
- 输入内容由 `web/src/hooks/useConversationRun.ts` 里的 `input` / `setInput` 管理；`ConversationComposer` 是纯展示组件，只接收 `input` 和 `onInputChange`。
- 现有相关测试：`web/src/App.test.ts` 断言了初始状态下 textarea 禁用和“发送”按钮禁用，没有组件级测试。

### 目标
- 在输入框上增加一个「展开 / 收起」切换：默认 2 行，展开后变高（建议 8 行），让用户有更多输入空间；再次点击恢复 2 行。
- 展开状态只影响 textarea 高度，不改动输入状态归属、发送、插话、停止等现有逻辑。

### 具体改动
1. 在 `ConversationComposer.tsx` 内新增局部 state：`const [expanded, setExpanded] = useState(false)`。
   - 这是纯展示状态，放组件内即可，不需要进 `useConversationRun`。
2. textarea 的 `rows` 改为 `expanded ? 8 : 2`。
3. 增加一个切换按钮，使用已有的 `lucide-react` 图标（如 `ChevronsUpDown` 或 `Maximize2` / `Minimize2`），文案「展开」/「收起」。
   - 加上 `aria-expanded={expanded}` 和明确的 `aria-label`，便于测试和可访问性。
   - `type="button"`，避免触发表单提交。
4. 保持 `resize-none`；展开后内容超过 8 行时 textarea 内部滚动。
5. 展开按钮位置建议放在 textarea 右上角（absolute 定位在容器内），不挤占下方状态行和「发送/插话/停止」按钮。

### 保持不变
- 表单提交逻辑（运行中提交 = 插话，非运行 = 发送）。
- `useConversationRun` 的 `input` / `setInput` / `start` / `steer` / `stop` 全部不动。
- `App.test.ts` 现有的 disabled 断言不动。

### 测试
- 新增 `web/src/components/ConversationComposer.test.tsx`：
  - 默认渲染 textarea 且 `rows` 为 2；
  - 点击「展开」后 textarea `rows` 为 8，按钮文案变为「收起」，`aria-expanded` 为 true；
  - 再点击「收起」恢复 `rows` 为 2；
  - 展开状态下「发送」按钮的 disabled 逻辑仍随输入变化。

### 验收
- 在 `web` 目录运行 `npm test`（Vitest），确认新增用例和现有 `App.test.ts` 全部通过。
- 运行前检查 `MY_AGENT_HARNESS_SANDBOX`；本改动是前端 UI，不涉及 macOS Seatbelt 沙箱，无需跳过相关用例。

确认后我就按这个计划实施。

用户：按照这个计划实施。
