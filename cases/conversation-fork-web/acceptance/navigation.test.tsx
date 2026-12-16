// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { api, chain, child, detail, first, json, leaf, openApp, root, turn } from "./fixture";

const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const running = detail(root, { turns: [first, turn(2, "继续核对账单")], defaultForkSeq: 2 });

it("keeps the existing root transcript and composer usable", async () => {
  await openApp({ details: [detail(root)] });
  await screen.findByText(first.userMessage);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "请继续" } });
  expect(button("发送").matches(":disabled")).toBe(false);
});

it("keeps steering and stop available during a run", async () => {
  await openApp({ details: [running] });
  await screen.findByRole("button", { name: "停止" });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "先看退款" } });
  for (const name of ["插话", "停止"]) expect(button(name).matches(":disabled")).toBe(false);
});

it("disables fork without a committed position", async () => {
  await openApp({ details: [detail(root, { turns: [], anchors: [], defaultForkSeq: null })] });
  expect(button("分叉").matches(":disabled,[aria-disabled=true]")).toBe(true);
});

it("previews the running opening message and cancels without a write", async () => {
  const requests = await openApp({ details: [running] });
  click("分叉");
  expect(screen.getByRole("dialog").textContent).toContain("继续核对账单");
  click("取消");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(requests.filter((r) => r.method === "POST")).toEqual([]);
  expect(button("停止")).toBeTruthy();
});

it("creates the child at the selected historical turn and opens its route", async () => {
  const path = api + "/" + root + ":fork";
  const requests = await openApp({
    details: [
      detail(root, {
        returns: [{ seq: 2, summary: "后来收到的结论" }],
        anchors: [...detail(root).anchors, { seq: 2, text: "后来收到的结论" }],
        defaultForkSeq: 2,
      }),
      detail(child),
    ],
    handle: (p) => (p === path ? json({ conversationId: child }, 201) : undefined),
  });
  click("分叉");
  expect(screen.getByRole("dialog").textContent).toContain("后来收到的结论");
  click("取消");
  const history = screen.getAllByRole("button", { name: "从此处分叉" });
  fireEvent.click(history[0]);
  expect(screen.getByRole("dialog").textContent).toContain(first.assistantMessage);
  expect(requests.some((r) => r.path === path)).toBe(false);
  click("创建子会话");
  await screen.findByRole("button", { name: "结束子会话" });
  expect(requests.filter((r) => r.path === path)).toEqual([{ path, method: "POST", body: { forkSeq: 1 } }]);
  expect(screen.queryByText("后来收到的结论")).toBeNull();
});

it("resumes the deepest child and switches levels through the tree", async () => {
  await openApp({ details: chain.map(({ id }) => detail(id, { chain })) });
  expect(screen.queryByRole("button", { name: /分叉$/ })).toBeNull();
  click("继续子会话");
  await screen.findByRole("button", { name: "结束子会话" });
  click("会话树");
  const tree = within(screen.getByRole("dialog"));
  expect(tree.getByText(chain[2].title)).toBeTruthy();
  fireEvent.click(tree.getByText(chain[1].title));
  await screen.findByRole("button", { name: "继续子会话" });
  expect(button("结束子会话").matches(":disabled,[aria-disabled=true]")).toBe(true);
});

it("places settled returns between turns and pending returns last", async () => {
  await openApp({
    details: [
      detail(root, {
        turns: [first, turn(3, "再次验证")],
        defaultForkSeq: 3,
        returns: [
          { seq: 2, summary: "已核对" },
          { seq: null, summary: "待写入结论" },
        ],
      }),
    ],
  });
  const texts = [first.userMessage, "已核对", "再次验证", "待写入结论"].map((text) => screen.getByText(text));
  for (let i = 1; i < texts.length; i++) {
    expect(texts[i - 1].compareDocumentPosition(texts[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  expect(screen.getByText("下一轮可用")).toBeTruthy();
});

it("redirects a closed deep link to the accessible parent", async () => {
  const requests = await openApp({
    initial: leaf,
    details: [detail(root), detail(child)],
    handle: (p) =>
      p === api + "/" + leaf
        ? json(
            {
              error: {
                code: "CONVERSATION_CLOSED",
                message: "Conversation is already discarded.",
                state: "discarded",
                redirectId: child,
                archived: false,
              },
            },
            410,
          )
        : undefined,
  });
  await waitFor(() => expect(requests.some((r) => r.path === api + "/" + child)).toBe(true));
  await screen.findByRole("button", { name: "结束子会话" });
});

it("offers historical fork on a settled return even after another turn", async () => {
  const later = turn(3, "再查一次", "最终答复");
  await openApp({
    details: [
      detail(root, {
        turns: [first, later],
        defaultForkSeq: 4,
        returns: [{ seq: 2, summary: "回传要点" }],
        anchors: [
          ...detail(root).anchors,
          { seq: 2, text: "回传要点" },
          { seq: 4, text: later.assistantMessage, turnId: later.id },
        ],
      }),
    ],
  });
  const history = screen.getAllByRole("button", { name: "从此处分叉" });
  expect(history).toHaveLength(3);
  fireEvent.click(history[1]);
  expect(screen.getByRole("dialog").textContent).toContain("回传要点");
});

it("keeps child history separate from the root-only sidebar", async () => {
  await openApp({ initial: child, details: [detail(root), detail(child)] });
  const sidebar = within(screen.getByRole("region", { name: "项目 payments" }));
  expect(sidebar.queryByText(chain[1].title)).toBeNull();
  expect(sidebar.getByText(chain[0].title).closest('[aria-current="page"]')).toBeTruthy();
  fireEvent.click(screen.getByText(/继承的历史/));
  expect(screen.getByText(first.userMessage)).toBeTruthy();
  expect(screen.getByText(first.assistantMessage!)).toBeTruthy();
});

it("reloads the parent when creation conflicts with an existing child", async () => {
  let conflict = false;
  const requests = await openApp({
    details: [detail(root), detail(child)],
    handle(path) {
      if (path === api + "/" + root + ":fork") {
        conflict = true;
        return json(
          { error: { code: "CONVERSATION_HAS_OPEN_CHILD", message: "Child already exists." } },
          409,
        );
      }
      if (conflict && path === api + "/" + root) return json(detail(root, { chain: chain.slice(0, 2) }));
    },
  });
  click("分叉");
  click("创建子会话");
  await waitFor(() => expect(requests.filter((r) => r.path === api + "/" + root).length).toBeGreaterThan(1));
  if (screen.queryByRole("dialog")) click("取消");
  await screen.findByRole("button", { name: "继续子会话" });
});
