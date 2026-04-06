import { XMLParser } from "fast-xml-parser";

type TallyAction =
  | "health"
  | "receivables"
  | "payables"
  | "daybook"
  | "trial_balance"
  | "custom_report";

interface TallyPrimePluginConfig {
  tallyBaseUrl?: string;
  tallyCompany?: string;
  tallyTimeoutMs?: number;
}

interface TallyPrimeInput {
  action: TallyAction;
  baseUrl?: string;
  company?: string;
  fromDate?: string;
  toDate?: string;
  reportName?: string;
  timeoutMs?: number;
  includeRawXml?: boolean;
}

interface TallyPrimeResult {
  ok: boolean;
  action: TallyAction;
  baseUrl: string;
  company?: string;
  reachable?: boolean;
  httpStatus?: number;
  reportName?: string;
  tallyStatus?: string | number | null;
  tallyError?: string | null;
  parsedResponse?: unknown;
  rawXmlPreview?: string;
  note?: string;
  error?: string;
}

const XML_PREVIEW_LIMIT = 12000;
const DEFAULT_TIMEOUT_MS = 8000;

const REPORT_IDS: Record<Exclude<TallyAction, "health" | "custom_report">, string> = {
  receivables: "Outstanding Receivables",
  payables: "Outstanding Payables",
  daybook: "Day Book",
  trial_balance: "Trial Balance",
};

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  parseTagValue: true,
  trimValues: true,
});

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function normalizeBaseUrl(raw?: string): string {
  const fallback = "http://127.0.0.1:9000";
  const trimmed = (raw || "").trim();
  const withProtocol =
    trimmed.length === 0
      ? fallback
      : /^https?:\/\//i.test(trimmed)
        ? trimmed
        : `http://${trimmed}`;
  return withProtocol.replace(/\/+$/, "");
}

function normalizeTimeoutMs(raw?: number): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.min(Math.round(raw), 60000);
  }
  return DEFAULT_TIMEOUT_MS;
}

function normalizeDate(raw?: string): string | undefined {
  if (!raw) {
    return undefined;
  }
  const digits = raw.trim().replace(/-/g, "");
  if (!/^\d{8}$/.test(digits)) {
    throw new Error("Dates must use YYYY-MM-DD or YYYYMMDD format.");
  }
  return digits;
}

function buildExportRequestXml(
  reportName: string,
  company?: string,
  fromDate?: string,
  toDate?: string,
): string {
  const staticVariables: string[] = [
    "<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>",
  ];

  if (company?.trim()) {
    staticVariables.push(
      `<SVCURRENTCOMPANY>${escapeXml(company.trim())}</SVCURRENTCOMPANY>`,
    );
  }

  if (fromDate) {
    staticVariables.push(`<SVFROMDATE TYPE="Date">${fromDate}</SVFROMDATE>`);
  }

  if (toDate) {
    staticVariables.push(`<SVTODATE TYPE="Date">${toDate}</SVTODATE>`);
  }

  return [
    "<ENVELOPE>",
    "  <HEADER>",
    "    <VERSION>1</VERSION>",
    "    <TALLYREQUEST>Export Data</TALLYREQUEST>",
    "    <TYPE>Data</TYPE>",
    `    <ID>${escapeXml(reportName)}</ID>`,
    "  </HEADER>",
    "  <BODY>",
    "    <DESC>",
    "      <STATICVARIABLES>",
    ...staticVariables.map((entry) => `        ${entry}`),
    "      </STATICVARIABLES>",
    "    </DESC>",
    "  </BODY>",
    "</ENVELOPE>",
  ].join("\n");
}

function readTallyStatus(parsed: unknown): string | number | null {
  if (!parsed || typeof parsed !== "object") {
    return null;
  }

  const envelope = (parsed as Record<string, unknown>).ENVELOPE;
  if (!envelope || typeof envelope !== "object") {
    return null;
  }

  const header = (envelope as Record<string, unknown>).HEADER;
  if (!header || typeof header !== "object") {
    return null;
  }

  const status = (header as Record<string, unknown>).STATUS;
  return typeof status === "string" || typeof status === "number" ? status : null;
}

function findFirstValue(value: unknown, keys: Set<string>): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const nested = findFirstValue(item, keys);
      if (nested) {
        return nested;
      }
    }
    return null;
  }

  if (!value || typeof value !== "object") {
    return null;
  }

  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (keys.has(key.toUpperCase())) {
      if (typeof nested === "string" && nested.trim()) {
        return nested.trim();
      }
      if (typeof nested === "number") {
        return String(nested);
      }
    }

    const found = findFirstValue(nested, keys);
    if (found) {
      return found;
    }
  }

  return null;
}

function compactValue(value: unknown, depth = 0): unknown {
  if (depth > 4) {
    return "[truncated]";
  }

  if (Array.isArray(value)) {
    const items = value.slice(0, 25).map((item) => compactValue(item, depth + 1));
    if (value.length > 25) {
      items.push(`[${value.length - 25} more items truncated]`);
    }
    return items;
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  const entries = Object.entries(value as Record<string, unknown>).slice(0, 50);
  const compacted: Record<string, unknown> = {};

  for (const [key, nested] of entries) {
    compacted[key] = compactValue(nested, depth + 1);
  }

  if (Object.keys(value as Record<string, unknown>).length > 50) {
    compacted.__truncated__ = "Additional keys omitted for brevity.";
  }

  return compacted;
}

function getReportName(input: TallyPrimeInput): string | null {
  if (input.action === "custom_report") {
    const custom = (input.reportName || "").trim();
    return custom || null;
  }

  if (input.action === "health") {
    return null;
  }

  return REPORT_IDS[input.action];
}

async function checkTallyHealth(baseUrl: string, timeoutMs: number): Promise<TallyPrimeResult> {
  const response = await fetch(baseUrl, {
    method: "GET",
    signal: AbortSignal.timeout(timeoutMs),
  });

  return {
    ok: true,
    action: "health",
    baseUrl,
    reachable: true,
    httpStatus: response.status,
    note:
      "TallyPrime responded over HTTP. If reports still fail, confirm the required company is open and XML/JSON exchange is enabled in TallyPrime.",
  };
}

export function createTallyPrimeTool(pluginConfig: TallyPrimePluginConfig = {}) {
  return {
    name: "tally_prime",
    description:
      "Query a TallyPrime instance over its HTTP XML interface. Supports health checks and common read-only accounting reports such as receivables, payables, day book, and trial balance.",

    parameters: {
      type: "object" as const,
      properties: {
        action: {
          type: "string",
          enum: [
            "health",
            "receivables",
            "payables",
            "daybook",
            "trial_balance",
            "custom_report",
          ],
          description: "Which TallyPrime action to run.",
        },
        baseUrl: {
          type: "string",
          description:
            "Optional TallyPrime URL override. Defaults to plugin config or http://127.0.0.1:9000.",
        },
        company: {
          type: "string",
          description:
            "Optional company name override. Useful when multiple companies exist in TallyPrime.",
        },
        fromDate: {
          type: "string",
          description: "Optional report start date in YYYY-MM-DD or YYYYMMDD format.",
        },
        toDate: {
          type: "string",
          description: "Optional report end date in YYYY-MM-DD or YYYYMMDD format.",
        },
        reportName: {
          type: "string",
          description:
            "Required when action is custom_report. Use the exact TallyPrime report name.",
        },
        timeoutMs: {
          type: "number",
          description: "Optional request timeout in milliseconds.",
        },
        includeRawXml: {
          type: "boolean",
          description: "Include a truncated raw XML preview from TallyPrime.",
        },
      },
      required: ["action"],
    },

    async execute(input: TallyPrimeInput): Promise<TallyPrimeResult> {
      const baseUrl = normalizeBaseUrl(input.baseUrl || pluginConfig.tallyBaseUrl);
      const timeoutMs = normalizeTimeoutMs(input.timeoutMs ?? pluginConfig.tallyTimeoutMs);
      const company = (input.company || pluginConfig.tallyCompany || "").trim() || undefined;

      try {
        if (input.action === "health") {
          return await checkTallyHealth(baseUrl, timeoutMs);
        }

        const reportName = getReportName(input);
        if (!reportName) {
          return {
            ok: false,
            action: input.action,
            baseUrl,
            company,
            error:
              "A report name is required for custom_report. Pass reportName or configure a standard action.",
          };
        }

        const fromDate = normalizeDate(input.fromDate);
        const toDate = normalizeDate(input.toDate);
        const requestXml = buildExportRequestXml(reportName, company, fromDate, toDate);

        const response = await fetch(baseUrl, {
          method: "POST",
          headers: {
            "Content-Type": "text/xml; charset=utf-8",
            Accept: "application/xml, text/xml",
          },
          body: requestXml,
          signal: AbortSignal.timeout(timeoutMs),
        });

        const rawXml = await response.text();
        const parsed = rawXml.trim() ? xmlParser.parse(rawXml) : null;
        const tallyStatus = readTallyStatus(parsed);
        const tallyError = parsed
          ? findFirstValue(parsed, new Set(["LINEERROR", "DATA", "DESC"]))
          : null;

        return {
          ok: response.ok && tallyStatus !== 0 && tallyStatus !== "0",
          action: input.action,
          baseUrl,
          company,
          httpStatus: response.status,
          reportName,
          tallyStatus,
          tallyError,
          parsedResponse: parsed ? compactValue(parsed) : null,
          rawXmlPreview:
            input.includeRawXml === false
              ? undefined
              : rawXml.slice(0, XML_PREVIEW_LIMIT),
          note:
            rawXml.length > XML_PREVIEW_LIMIT
              ? "The XML response was truncated for the model context."
              : undefined,
        };
      } catch (error) {
        return {
          ok: false,
          action: input.action,
          baseUrl,
          company,
          error: `TallyPrime request failed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    },
  };
}
