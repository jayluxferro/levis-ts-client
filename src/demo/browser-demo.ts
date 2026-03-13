import { LevisBrowserClient } from "../client.js";

function mustQuery<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`browser demo DOM not found for selector: ${selector}`);
  }
  return element;
}

const statusEl = mustQuery<HTMLElement>("[data-status]");
const logEl = mustQuery<HTMLElement>("[data-log]");
const formEl = mustQuery<HTMLFormElement>("[data-form]");
const urlInput = mustQuery<HTMLInputElement>("[name='url']");
const interestInput = mustQuery<HTMLInputElement>("[name='interest']");
const payloadInput = mustQuery<HTMLInputElement>("[name='payload']");
const connectButton = mustQuery<HTMLButtonElement>("[data-connect]");
const disconnectButton = mustQuery<HTMLButtonElement>("[data-disconnect]");

let client: LevisBrowserClient | undefined;

function setStatus(text: string): void {
  statusEl.textContent = text;
}

function log(message: string): void {
  const stamp = new Date().toLocaleTimeString();
  logEl.textContent = `[${stamp}] ${message}\n${logEl.textContent}`.trim();
}

async function connect(): Promise<void> {
  if (client) {
    client.close();
  }

  client = new LevisBrowserClient({ url: urlInput.value });
  await client.connect();
  setStatus(`connected to ${urlInput.value}`);
  connectButton.disabled = true;
  disconnectButton.disabled = false;
  log(`connected to ${urlInput.value}`);
}

function disconnect(): void {
  client?.close();
  client = undefined;
  setStatus("disconnected");
  connectButton.disabled = false;
  disconnectButton.disabled = true;
  log("connection closed");
}

connectButton.addEventListener("click", async () => {
  try {
    await connect();
  } catch (error) {
    setStatus("connection failed");
    log(`connect failed: ${error instanceof Error ? error.message : String(error)}`);
  }
});

disconnectButton.addEventListener("click", () => {
  disconnect();
});

formEl.addEventListener("submit", async (event) => {
  event.preventDefault();

  if (!client) {
    log("connect before sending a packet");
    return;
  }

  try {
    const payload = payloadInput.value ? new TextEncoder().encode(payloadInput.value) : undefined;
    await client.sendInterest(interestInput.value, payload);
    log(`sent interest \"${interestInput.value}\" (${payload?.length ?? 0} payload bytes)`);
  } catch (error) {
    log(`send failed: ${error instanceof Error ? error.message : String(error)}`);
  }
});

setStatus("disconnected");
log("ready — start the local bridge, then connect");
