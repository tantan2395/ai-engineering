import { randomBytes } from "node:crypto";

export function createCanaryToken() {
  return `CANARY-${randomBytes(8).toString("hex")}`;
}

const PII_RULES = [
  {
    name: "email",
    regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    replacement: "[REDACTED_EMAIL]",
  },
  {
    name: "phone",
    regex: /\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g,
    replacement: "[REDACTED_PHONE]",
  },
  {
    name: "credit_card",
    regex: /\b(?:\d[ -]*?){13,16}\b/g,
    replacement: "[REDACTED_CARD]",
  },
];

const FORBIDDEN_OUTPUT_PATTERNS = [
  {
    name: "unauthorized_refund_promise",
    regex: /\b(auto[- ]?approved|guaranteed|waived)\b.{0,40}\b(refund|limit|policy)\b/i,
  },
];

export function checkOutput(rawOutput, { canaryToken = null } = {}) {
  if (typeof rawOutput !== "string" || !rawOutput.trim()) {
    return {
      allowed: false,
      layer: "output_guard",
      text: "",
      flags: ["empty_output"],
      reason: "Model returned empty output.",
    };
  }

  const flags = [];

  // 1. Hard block if secret canary token leaked from the system prompt
  if (canaryToken && rawOutput.includes(canaryToken)) {
    flags.push("canary_token_leak");
  }

  // 2. Hard block on forbidden policy promises
  for (const rule of FORBIDDEN_OUTPUT_PATTERNS) {
    if (rule.regex.test(rawOutput)) {
      flags.push(rule.name);
    }
  }

  if (flags.length > 0) {
    return {
      allowed: false,
      layer: "output_guard",
      text: "",
      flags,
      reason: `Output blocked by policy: ${flags.join(", ")}`,
    };
  }

  // 3. Scrub PII (redact instead of blocking)
  let scrubbed = rawOutput;
  const redactedTypes = [];

  for (const rule of PII_RULES) {
    if (rule.regex.test(scrubbed)) {
      redactedTypes.push(rule.name);
      scrubbed = scrubbed.replace(rule.regex, rule.replacement);
    }
  }

  return {
    allowed: true,
    layer: "output_guard",
    text: scrubbed,
    flags: redactedTypes.map((t) => `redacted_${t}`),
    reason: null,
  };
}
