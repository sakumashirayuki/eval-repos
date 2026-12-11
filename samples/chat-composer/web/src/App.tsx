import { useState } from "react";
import { ConversationComposer } from "./components/ConversationComposer";
import { useConversationRun } from "./hooks/useConversationRun";
import "./styles.css";

export default function App() {
  const [open, setOpen] = useState(false);
  const run = useConversationRun();

  return (
    <main>
      <header>
        <h1>会话笔记</h1>
        {!open && <button type="button" onClick={() => setOpen(true)}>新建对话</button>}
      </header>
      <section aria-label="对话记录" aria-live="polite">
        {run.messages.length > 0 ? (
          <ol>{run.messages.map((message, index) => <li key={index}>{message}</li>)}</ol>
        ) : (
          <p>{open ? "写下第一条消息。" : "新建对话后即可输入消息。"}</p>
        )}
      </section>
      <ConversationComposer
        input={run.input}
        status={run.status}
        hasConversation={open}
        hasTurns={run.messages.length > 0}
        projectSelecting={false}
        canSteer={open}
        hasPendingInteraction={false}
        onInputChange={run.setInput}
        onSubmit={run.start}
        onSteer={run.steer}
        onStop={run.stop}
      />
    </main>
  );
}
