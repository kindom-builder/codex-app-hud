import { basename } from "node:path";

const hidden = "[redacted]";
const credentials = "(?:[a-z0-9_-]{0,64}(?:api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|id[_-]?token|session[_-]?token|private[_-]?key|client[_-]?secret|password|passwd|credential|secret|token)[a-z0-9_-]{0,32})";
const credentialValue = "(?:\"[^\"\\r\\n]*\"|'[^'\\r\\n]*'|[^\\s,;}\"'&]+)";
const assignment = new RegExp("([\\x22\\x27]?\\b" + credentials + "[\\x22\\x27]?\\s*(?:=|:)\\s*)" + credentialValue, "gi");
const option = new RegExp("(--" + credentials + "(?:=|\\s+))" + credentialValue, "gi");
const aliases = new Map([
  ["functions.exec", "Run tools"], ["exec_command", "Run shell command"], ["write_stdin", "Read terminal output"],
  ["apply_patch", "Apply file changes"], ["collaboration.spawn_agent", "Start subagent"],
]);

export function redactLog(value) {
  if (typeof value !== "string") return "";
  return value
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/gi, hidden)
    .replace(/((?:authorization|proxy-authorization|cookie|set-cookie)\s*:\s*)[^\r\n"'\x60]+/gi, "$1" + hidden)
    .replace(/("(?:authorization|proxy-authorization|cookie|set-cookie)"\s*:\s*)"[^"\r\n]*"/gi, '$1"' + hidden + '"')
    .replace(/\b(Bearer|Basic)\s+[\w+./=~-]{8,}/gi, "$1 " + hidden)
    .replace(/(\b[a-z][\w+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1" + hidden + "@")
    .replace(/([?&](?:sig|signature|x-amz-signature|x-amz-credential|code|key|token)=)[^\s&#"']+/gi, "$1" + hidden)
    .replace(/((?:--user|-u)\s+)(?:"[^"\r\n]*:[^"\r\n]*"|'[^'\r\n]*:[^'\r\n]*'|[^\s"']+:[^\s"']+)/gi, "$1" + hidden)
    .replace(assignment, "$1" + hidden)
    .replace(option, "$1" + hidden)
    .replace(/\b(?:sk-[\w-]{16,}|gh[pousr]_[\w]{16,}|github_pat_[\w]{16,}|xox[baprs]-[\w-]{12,}|npm_[\w]{20,}|AIza[\w-]{30,}|(?:AKIA|ASIA)[A-Z0-9]{16})\b/g, hidden)
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g, hidden);
}

export function readableLabel(value) {
  if (aliases.has(value)) return aliases.get(value);
  const label = String(value ?? "").replace(/^.*__/, "").replace(/[_-]+/g, " ").trim();
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : "";
}

export function commandText(command) {
  if (!Array.isArray(command)) return typeof command === "string" ? command : "";
  if (/^(bash|zsh|sh|fish)$/.test(basename(command[0] ?? "")) && /^-[a-z]*c$/.test(command[1] ?? "") &&
      command.length === 3) return command[2];
  return command.join(" ");
}

export function shellTitle(command, parsed = [], skillForPath) {
  const operations = parsed.filter(item => ["read", "search", "list_files"].includes(item?.type));
  const first = operations[0];
  if (first && operations.length === 1 && first.type === "read") {
    const skill = skillForPath(first.path);
    if (skill) return "Read " + readableLabel(skill.name) + " skill";
    if (typeof first.path === "string") return "Read " + basename(first.path);
  }
  if (first) return { read: "Read files", search: "Search files", list_files: "List files" }[first.type];
  let exe = Array.isArray(command) ? basename(command[0] ?? "") : "";
  if (!exe || /^(bash|zsh|sh|fish)$/.test(exe)) {
    const script = Array.isArray(command) ? command.at(-1) : command;
    exe = typeof script === "string" ? basename(script.trim().match(/^[\w./-]+/)?.[0] ?? "") : "";
  }
  if (/^(python\d?(?:\.\d+)?|ruby|perl)$/.test(exe)) return "Run " + readableLabel(exe) + " script";
  if (exe === "sqlite3") return "Query local database";
  if (exe === "git") return "Run Git command";
  if (exe === "node") return "Run Node.js";
  if (exe === "curl") return "Run curl request";
  return "Run shell command";
}
