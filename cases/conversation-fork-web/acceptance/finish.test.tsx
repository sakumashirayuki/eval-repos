// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { answer, api, child, detail, json, leaf, openApp, root } from "./fixture";

const generate = api + "/" + child + ":summary";
const finish = api + "/" + child + ":finishFork";
const button = (name: string) => within(screen.getByRole("dialog")).getByRole("button", { name });

async function openFinish(handle?: Parameters<typeof openApp>[0]["handle"], empty = false) {
  const requests = await openApp({
    initial: child,
    details: [
      detail(root),
      detail(
        child,
        empty
          ? {}
          : {
              turns: [answer],
              revision: 7,
              defaultForkSeq: 3,
              anchors: [{ seq: 3, turnId: answer.id, text: answer.assistantMessage }],
            },
      ),
    ],
    handle,
  });
  fireEvent.click(screen.getByRole("button", { name: "结束子会话" }));
  const field = within(screen.getByRole("dialog")).getByRole("textbox") as HTMLTextAreaElement;
  return { field, requests };
}

it("returns only the edited summary after explicit confirmation", async () => {
  let resolve!: (value: Response) => void;
  const pending = new Promise<Response>((done) => {
    resolve = done;
  });
  const { field, requests } = await openFinish((path) => {
    if (path === generate) return pending;
    if (path === finish) return json({ state: "returned", redirectId: root, archived: false });
  });
  expect(field.value).toBe(answer.assistantMessage);
  fireEvent.click(button("生成摘要"));
  expect(field.disabled || field.readOnly).toBe(true);
  expect(button("回传并结束").matches(":disabled")).toBe(true);
  resolve(json({ summary: "模型草稿" }));
  await screen.findByDisplayValue("模型草稿");
  expect(requests.some((r) => r.path === finish)).toBe(false);
  fireEvent.change(field, { target: { value: "确认后的结论" } });
  fireEvent.click(button("回传并结束"));
  await waitFor(() => expect(requests.some((r) => r.path === api + "/" + root)).toBe(true));
  await waitFor(() => expect(screen.getByTestId("current-route").textContent).toBe("/conversations/" + root));
  expect(requests.filter((r) => r.method === "POST")).toEqual([
    { method: "POST", path: generate, body: { revision: 7 } },
    { method: "POST", path: finish, body: { revision: 7, action: "return", summary: "确认后的结论" } },
  ]);
});

it("keeps the draft after a failed generation and allows retry", async () => {
  let count = 0;
  const { field } = await openFinish((path) => {
    if (path !== generate) return;
    if (++count === 1) return json({ error: { code: "SUMMARY_TIMEOUT", message: "Timeout" } }, 504);
    return json({ summary: "第二次生成" });
  });
  fireEvent.change(field, { target: { value: "原稿" } });
  fireEvent.click(button("生成摘要"));
  await screen.findByRole("alert");
  expect(field.value).toBe("原稿");
  fireEvent.click(button("生成摘要"));
  await screen.findByDisplayValue("第二次生成");
});

it("starts empty with inherited history alone and allows cancellation", async () => {
  const { field, requests } = await openFinish(undefined, true);
  expect(field.value).toBe("");
  expect(button("生成摘要").matches(":disabled")).toBe(true);
  fireEvent.change(field, { target: { value: "   " } });
  expect(button("回传并结束").matches(":disabled")).toBe(true);
  fireEvent.click(button("取消"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(requests.some((r) => r.method === "POST")).toBe(false);
});

it("discards without generating or sending any summary", async () => {
  const { requests } = await openFinish((path) =>
    path === finish ? json({ state: "discarded", redirectId: root, archived: false }) : undefined,
  );
  fireEvent.click(button("丢弃子会话"));
  await waitFor(() => expect(requests.some((r) => r.path === api + "/" + root)).toBe(true));
  await waitFor(() => expect(screen.getByTestId("current-route").textContent).toBe("/conversations/" + root));
  expect(requests.filter((r) => r.method === "POST")).toEqual([
    { method: "POST", path: finish, body: { revision: 7, action: "discard" } },
  ]);
});

it("returns a manual draft to the direct parent of a nested child", async () => {
  const path = api + "/" + leaf + ":finishFork";
  const requests = await openApp({
    initial: leaf,
    details: [
      detail(root),
      detail(leaf),
      detail(child, {
        turns: [answer],
        returns: [{ seq: 4, summary: "手写的结论" }],
        defaultForkSeq: 4,
        anchors: [
          { seq: 3, text: answer.assistantMessage, turnId: answer.id },
          { seq: 4, text: "手写的结论" },
        ],
      }),
    ],
    handle: (p) => (p === path ? json({ state: "returned", redirectId: child, archived: false }) : undefined),
  });
  fireEvent.click(screen.getByRole("button", { name: "结束子会话" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByRole("textbox"), { target: { value: "手写的结论" } });
  fireEvent.click(button("回传并结束"));
  await waitFor(() => expect(screen.getByTestId("current-route").textContent).toBe("/conversations/" + child));
  await screen.findByText("手写的结论");
  expect(requests.filter((r) => r.method === "POST")).toEqual([
    { method: "POST", path, body: { revision: 2, action: "return", summary: "手写的结论" } },
  ]);
});
