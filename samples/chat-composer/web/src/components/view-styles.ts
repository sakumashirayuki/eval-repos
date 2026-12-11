import type { RunStatus } from "../run-state";

export const statusLabels: Record<RunStatus, string> = {
  idle: "等待对话",
  running: "运行中",
  stopping: "正在停止",
  completed: "已完成",
  error: "运行失败",
  cancelled: "已停止",
};

export const surfaceClasses =
  "border border-[rgba(20,32,27,0.12)] bg-[#fcfcf9]";
