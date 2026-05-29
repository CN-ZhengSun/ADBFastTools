export type IssueSeverity = 'critical' | 'high' | 'medium';

export type LogIssueType =
  | 'ANR'
  | 'CRASH'
  | 'NATIVE_CRASH'
  | 'FATAL'
  | 'PROCESS_DIED'
  | 'WATCHDOG';

export type LogIssue = {
  id: string;
  type: LogIssueType;
  severity: IssueSeverity;
  line: string;
};

export type LogAnalysisReport = {
  packageName: string;
  scannedLines: number;
  matchedLines: number;
  issues: LogIssue[];
  counts: Record<LogIssueType, number>;
  summary: string;
};

const ISSUE_PATTERNS: Array<{ type: LogIssueType; severity: IssueSeverity; re: RegExp }> = [
  { type: 'ANR', severity: 'critical', re: /ANR in\s+([A-Za-z0-9._$]+)/i },
  { type: 'ANR', severity: 'critical', re: /Application Not Responding/i },
  { type: 'CRASH', severity: 'critical', re: /FATAL EXCEPTION/i },
  { type: 'NATIVE_CRASH', severity: 'critical', re: /signal\s+\d+\s+\(SIG[A-Z0-9]+\)/i },
  { type: 'FATAL', severity: 'high', re: /\b(AndroidRuntime|RuntimeException|IllegalStateException|NullPointerException)\b/i },
  { type: 'PROCESS_DIED', severity: 'high', re: /Process\s+[A-Za-z0-9._:$]+\s+has died/i },
  { type: 'WATCHDOG', severity: 'medium', re: /\bwatchdog\b/i },
];

const EMPTY_COUNTS: Record<LogIssueType, number> = {
  ANR: 0,
  CRASH: 0,
  NATIVE_CRASH: 0,
  FATAL: 0,
  PROCESS_DIED: 0,
  WATCHDOG: 0,
};

function includesPackage(line: string, pkg: string): boolean {
  if (!pkg) return true;
  return line.toLowerCase().includes(pkg.toLowerCase());
}

function createIssueId(type: LogIssueType, line: string): string {
  return `${type}:${line.trim()}`;
}

export function analyzeLogs(rawText: string, packageName: string): LogAnalysisReport {
  const normalizedPkg = packageName.trim();
  const lines = rawText.replace(/\r/g, '').split('\n').filter((line) => line.trim().length > 0);
  const filtered = normalizedPkg ? lines.filter((line) => includesPackage(line, normalizedPkg)) : lines;

  const issues: LogIssue[] = [];
  const counts: Record<LogIssueType, number> = { ...EMPTY_COUNTS };
  const seen = new Set<string>();

  for (const line of filtered) {
    for (const rule of ISSUE_PATTERNS) {
      if (!rule.re.test(line)) continue;
      const id = createIssueId(rule.type, line);
      if (seen.has(id)) continue;
      seen.add(id);
      counts[rule.type] += 1;
      issues.push({
        id,
        type: rule.type,
        severity: rule.severity,
        line,
      });
    }
  }

  const criticalCount = issues.filter((i) => i.severity === 'critical').length;
  const highCount = issues.filter((i) => i.severity === 'high').length;
  const mediumCount = issues.filter((i) => i.severity === 'medium').length;
  const summary = `扫描 ${lines.length} 行，包名匹配 ${filtered.length} 行，发现 ${issues.length} 条风险（严重 ${criticalCount} / 高 ${highCount} / 中 ${mediumCount}）。`;

  return {
    packageName: normalizedPkg,
    scannedLines: lines.length,
    matchedLines: filtered.length,
    issues: issues.slice(0, 100),
    counts,
    summary,
  };
}
