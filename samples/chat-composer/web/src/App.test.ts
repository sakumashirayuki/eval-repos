// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import App from "./App";

afterEach(cleanup);

it("keeps input and send disabled before a conversation is opened", () => {
  render(createElement(App));
  expect(screen.getByRole("textbox").hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("button", { name: "发送" }).hasAttribute("disabled")).toBe(true);
});

it("allows sending, steering and stopping a local conversation", () => {
  render(createElement(App));
  fireEvent.click(screen.getByRole("button", { name: "新建对话" }));
  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: "第一条消息" } });
  fireEvent.click(screen.getByRole("button", { name: "发送" }));
  fireEvent.change(input, { target: { value: "补充消息" } });
  fireEvent.click(screen.getByRole("button", { name: "插话" }));
  expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["第一条消息", "补充消息"]);
  fireEvent.click(screen.getByRole("button", { name: "停止" }));
  expect(screen.getByText("已停止")).toBeTruthy();
});
