import { useEffect, useState } from "react";
import type { RunStatus } from "../run-state";

export function useConversationRun() {
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<string[]>([]);
  const [status, setStatus] = useState<RunStatus>("idle");

  useEffect(() => {
    if (status !== "running") return;
    const timer = window.setTimeout(() => setStatus("completed"), 5000);
    return () => window.clearTimeout(timer);
  }, [status]);

  function addMessage() {
    const text = input.trim();
    if (!text) return;
    setMessages((previous) => [...previous, text]);
    setInput("");
  }

  function start() {
    if (!input.trim()) return;
    addMessage();
    setStatus("running");
  }

  return { input, setInput, status, messages, start, steer: addMessage, stop: () => setStatus("cancelled") };
}
