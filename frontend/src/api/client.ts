import type { ApiErrorBody, ApiSuccessBody } from './types';
import {
  clearSession,
  getAccessToken,
  getRefreshToken,
  setTokens,
} from '../auth/session';
import { isReviewFixtureMode } from '../config/reviewMode';
import { ApiError } from './errors';
import { fixtureApiRequest } from './fixtures/mockApi';

export { ApiError };

const API_BASE = '/api/v1';

type RequestOptions = Omit<RequestInit, 'body'> & {
  body?: unknown;
  auth?: boolean;
  retryOnUnauthorized?: boolean;
};

async function parseJson<T>(response: Response): Promise<T> {
  const text = await response.text();
  if (!text) {
    throw new ApiError(response.status, 'EMPTY_RESPONSE', 'Empty response from server');
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError(response.status, 'INVALID_JSON', 'Invalid JSON response from server');
  }
}

async function refreshAccessToken(): Promise<boolean> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) {
    return false;
  }
  if (isReviewFixtureMode) {
    try {
      await fixtureApiRequest<{ accessToken: string; refreshToken: string }>('/auth/refresh', {
        method: 'POST',
        body: { refreshToken },
        auth: false,
      });
      return true;
    } catch {
      clearSession();
      return false;
    }
  }
  const response = await fetch(`${API_BASE}/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken }),
  });
  const payload = await parseJson<ApiSuccessBody<{ accessToken: string; refreshToken: string }> | ApiErrorBody>(
    response,
  );
  if (!response.ok || !payload.success) {
    clearSession();
    return false;
  }
  setTokens(payload.data.accessToken, payload.data.refreshToken);
  return true;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  if (isReviewFixtureMode) {
    const { auth = true, retryOnUnauthorized = true } = options;
    try {
      return await fixtureApiRequest<T>(path, options);
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.status === 401 &&
        auth &&
        retryOnUnauthorized &&
        getRefreshToken()
      ) {
        const refreshed = await refreshAccessToken();
        if (refreshed) {
          return apiRequest<T>(path, { ...options, retryOnUnauthorized: false });
        }
      }
      if (error instanceof ApiError && error.status === 401 && auth) {
        clearSession();
      }
      throw error;
    }
  }

  const { body, auth = true, retryOnUnauthorized = true, headers: initHeaders, ...rest } = options;
  const headers = new Headers(initHeaders);
  if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }
  if (auth) {
    const token = getAccessToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...rest,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (response.status === 401 && auth && retryOnUnauthorized && getRefreshToken()) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      return apiRequest<T>(path, { ...options, retryOnUnauthorized: false });
    }
  }

  const payload = await parseJson<ApiSuccessBody<T> | ApiErrorBody>(response);
  if (!payload.success) {
    if (response.status === 401 && auth) {
      clearSession();
    }
    throw new ApiError(response.status, payload.error.code, payload.error.message, payload.error.details);
  }
  return payload.data;
}

export const api = {
  login: (email: string, password: string) =>
    apiRequest<import('./types').LoginResult>('/auth/login', {
      method: 'POST',
      body: { email, password },
      auth: false,
    }),
  logout: (refreshToken: string) =>
    apiRequest<{ revoked: boolean }>('/auth/logout', {
      method: 'POST',
      body: { refreshToken },
    }),
  /**
   * Redeem the single-use 45-second handoff code issued by `/api/v1/auth/sso/callback`.
   */
  ssoExchange: (code: string) =>
    apiRequest<import('./types').LoginResult>('/auth/sso/exchange', {
      method: 'POST',
      body: { code },
      auth: false,
      retryOnUnauthorized: false,
    }),
  ssoMe: () => apiRequest<import('./types').EmployeePublic>('/auth/sso/me'),
  /**
   * SSO logout. The server revokes the access and refresh tokens BEFORE this resolves, so the session is already
   * dead when the browser leaves the app. Returns the validated MJU signout URL and post-signout landing page.
   */
  ssoLogout: (refreshToken: string) =>
    apiRequest<{ revoked: boolean; signoutUrl?: string; afterSignoutUrl?: string }>('/auth/sso/logout', {
      method: 'POST',
      body: { refreshToken },
    }),
  me: () => apiRequest<import('./types').EmployeePublic>('/auth/me'),
  attendanceDaily: (date: string) =>
    apiRequest<import('./types').AttendanceRecord[]>(`/attendance/daily/${date}`),
  attendanceMe: (date: string) =>
    apiRequest<import('./types').AttendanceRecord[]>(`/attendance/me/${date}`),
  attendanceMonthly: (employeeUid: string, year: number, month: number) =>
    apiRequest<import('./types').MonthlySummary>(
      `/attendance/monthly/${employeeUid}/${year}/${month}`,
    ),
  employeeAttendance: (employeeUid: string) =>
    apiRequest<import('./types').AttendanceRecord[]>(`/employees/${encodeURIComponent(employeeUid)}/attendance`),
  leaveList: (employeeUid?: string, year?: number) => {
    const params = new URLSearchParams();
    if (employeeUid) params.set('employeeUid', employeeUid);
    if (year) params.set('year', String(year));
    const query = params.toString();
    return apiRequest<import('./types').LeaveRow[]>(`/leave${query ? `?${query}` : ''}`);
  },
  // `basis` omitted = the long-standing calendar-year balance. `fiscal` takes a พ.ศ. fiscal year (e.g. 2570).
  leaveBalance: (employeeUid: string, year: number, basis: 'calendar' | 'fiscal' = 'calendar') =>
    apiRequest<import('./types').LeaveBalanceRow[]>(
      `/leave/balance/${encodeURIComponent(employeeUid)}?year=${year}${basis === 'fiscal' ? '&basis=fiscal' : ''}`,
    ),
  // Everyone in the caller's scope in ONE request (executive / manager). `division` is optional.
  leaveEntitlements: (year: number, division = '') =>
    apiRequest<import('./types').EntitlementOverview>(`/leave/entitlements?year=${year}${division ? `&division=${encodeURIComponent(division)}` : ''}`),
  // The owner's data entry (executive with an organization grant). Absent key = unchanged, null = clear.
  saveLeaveEntitlementFacts: (employeeUid: string, year: number, body: import('./types').EntitlementFactsInput) =>
    apiRequest<{ changed: number; rows: import('./types').LeaveBalanceRow[] }>(
      `/leave/entitlements/${encodeURIComponent(employeeUid)}?year=${year}`, { method: 'PUT', body },
    ),
  // Owner-only: upload -> dry run (confirm=false) -> confirmed import, through the HR import service.
  importLeaveEntitlementFiles: (body: { profile?: string; entitlement?: string; confirm: boolean }) =>
    apiRequest<import('./types').ImportResult>('/leave/entitlements/import', { method: 'POST', body }),
  bulkLeaveEligibility: (body: { employeeUids: string[]; confirmed: boolean | null; reference?: string }) =>
    apiRequest<import('./types').BulkEligibilityResult>('/leave/entitlements/eligibility', { method: 'POST', body }),
  leaveHistory: (employeeUid: string) =>
    apiRequest<import('./types').LeaveRow[]>(`/leave/history/${employeeUid}`),
  organizationReport: (year: number, month: number) =>
    apiRequest<import('./types').OrganizationReport>(`/reports/organization?year=${year}&month=${month}`),
  divisionReport: (year: number, month: number) =>
    apiRequest<import('./types').DivisionReport>(`/reports/divisions?year=${year}&month=${month}`),
  leaveReviewList: (year: number, month: number, filter: string) =>
    apiRequest<import('./types').LeaveReviewList>(`/leave-review?year=${year}&month=${month}&filter=${filter}`),
  leaveReviewDecide: (decisions: import('./types').LeaveDecisionInput[]) =>
    apiRequest<import('./types').LeaveDecisionResult>('/leave-review/decisions', { method: 'POST', body: { decisions } }),
  leaveRequestSubmit: (input: import('./types').LeaveRequestInput) =>
    apiRequest<import('./types').LeaveRequestRow>('/leave-requests', { method: 'POST', body: input }),
  leaveRequestsMine: () => apiRequest<{ rows: import('./types').LeaveRequestRow[] }>('/leave-requests/mine'),
  leaveRequestInbox: (stage?: import('./types').LeaveStageNo) =>
    apiRequest<import('./types').LeaveRequestInbox>(`/leave-requests/inbox${stage === undefined ? '' : `?stage=${stage}`}`),
  leaveRequestCommittee: () => apiRequest<import('./types').LeaveMyCommittee>('/leave-requests/committee'),
  leaveCommittees: () => apiRequest<import('./types').LeaveCommittees>('/leave-requests/committees'),
  leaveCommitteeSave: (unitCode: string, assignments: Partial<Record<import('./types').LeaveCommitteeRoleCode, string | null>>) =>
    apiRequest<import('./types').LeaveCommitteeUnit>(`/leave-requests/committees/${encodeURIComponent(unitCode)}`, { method: 'PUT', body: { assignments } }),
  employeeCreate: (body: import('./types').EmployeeAdminInput & { employeeType: import('./types').EmployeeAdminType }) =>
    apiRequest<{ employeeUid: string }>('/employees', { method: 'POST', body }),
  employeeUpdate: (employeeUid: string, body: Partial<import('./types').EmployeeAdminInput> & { role?: import('./types').EmployeeAdminRole; attendanceExempt?: boolean; endDate?: string | null }) =>
    apiRequest<{ employeeUid: string; changed: string[] }>(`/employees/${encodeURIComponent(employeeUid)}`, { method: 'PATCH', body }),
  leaveRequestDecide: (requestUid: string, action: 'approve' | 'reject', signature: string, note?: string) =>
    apiRequest<import('./types').LeaveRequestDecisionResult>(`/leave-requests/${encodeURIComponent(requestUid)}/decision`, { method: 'POST', body: { action, signature, ...(note ? { note } : {}) } }),
  leaveRequestCancel: (requestUid: string) =>
    apiRequest<import('./types').LeaveRequestRow>(`/leave-requests/${encodeURIComponent(requestUid)}/cancel`, { method: 'POST' }),
  leaveMonthlyReport: (query: import('./types').LeaveReportQuery) =>
    apiRequest<import('./types').LeaveMonthlyReport>(`/reports/leave-monthly?${leaveReportParams(query)}`),
  attendanceAnalytics: (query: import('./types').AttendanceAnalyticsQuery) =>
    apiRequest<import('./types').AttendanceAnalyticsReport>(`/reports/attendance-analytics?${attendanceAnalyticsParams(query)}`),
  personalReport: (year: number, month: number) =>
    apiRequest<import('./types').PersonalReport>(`/reports/personal?year=${year}&month=${month}`),
};

/** Opens the printed leave form (PDF) in a new tab. The request needs the bearer token, so it goes through fetch. */
export async function openLeaveRequestForm(requestUid: string): Promise<void> {
  const blob = await fetchLeaveRequestFile(`/leave-requests/${encodeURIComponent(requestUid)}/form`);
  const url = URL.createObjectURL(blob);
  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function downloadLeaveRequestAttachment(requestUid: string, attachmentUid: string, fileName: string): Promise<void> {
  const blob = await fetchLeaveRequestFile(`/leave-requests/${encodeURIComponent(requestUid)}/attachments/${encodeURIComponent(attachmentUid)}`);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

async function fetchLeaveRequestFile(path: string): Promise<Blob> {
  if (isReviewFixtureMode) throw new ApiError(501, 'NOT_AVAILABLE_IN_REVIEW', 'ไฟล์และแบบฟอร์มพิมพ์ไม่มีในโหมดตรวจสอบหน้าจอ');
  const token = getAccessToken();
  const response = await fetch(`${API_BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!response.ok) throw new ApiError(response.status, response.status === 403 ? 'FORBIDDEN' : 'DOWNLOAD_FAILED', 'Download failed');
  return response.blob();
}

export async function downloadPersonalReport(year: number, month: number, format: 'pdf' | 'xlsx'): Promise<void> {
  return downloadReport('personal', year, month, format);
}

export async function downloadOrganizationReport(year: number, month: number, format: 'pdf' | 'xlsx'): Promise<void> {
  return downloadReport('organization', year, month, format);
}

/** Query string for the leave report: only the filters that are set are sent (month null = whole year). */
export function leaveReportParams(query: import('./types').LeaveReportQuery): string {
  const params = new URLSearchParams({ year: String(query.year) });
  if (query.month) params.set('month', String(query.month));
  for (const key of ['from', 'to', 'division', 'employeeUid', 'status', 'type'] as const) {
    const value = query[key];
    if (value) params.set(key, value);
  }
  return params.toString();
}

/** Query string for the attendance analytics report (month null = whole year). */
export function attendanceAnalyticsParams(query: import('./types').AttendanceAnalyticsQuery): string {
  const params = new URLSearchParams({ year: String(query.year) });
  if (query.month) params.set('month', String(query.month));
  for (const key of ['from', 'to', 'division', 'employeeUid'] as const) {
    const value = query[key];
    if (value) params.set(key, value);
  }
  return params.toString();
}

export async function downloadLeaveMonthly(query: import('./types').LeaveReportQuery, format: 'pdf' | 'xlsx'): Promise<void> {
  const token = getAccessToken();
  const response = await fetch(
    `${API_BASE}/reports/leave-monthly/export?${leaveReportParams(query)}&format=${format}`,
    { headers: token ? { Authorization: `Bearer ${token}` } : {} },
  );
  if (!response.ok) {
    throw new ApiError(response.status, 'EXPORT_FAILED', response.status === 403 ? 'ไม่มีสิทธิ์ส่งออกรายงานนี้' : 'Export failed');
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `leave-${query.year + 543}-${query.month ? String(query.month).padStart(2, '0') : 'all'}.${format}`;
  link.click();
  URL.revokeObjectURL(url);
}

/** Owner-only template download (profile or entitlement), CSV or Excel. */
export async function downloadEntitlementTemplate(kind: 'profile' | 'entitlement', format: 'csv' | 'xlsx', year: number): Promise<void> {
  const token = getAccessToken();
  const response = await fetch(
    `${API_BASE}/leave/entitlements/template?kind=${kind}&format=${format}&year=${year}`,
    { headers: token ? { Authorization: `Bearer ${token}` } : {} },
  );
  if (!response.ok) {
    throw new ApiError(response.status, 'EXPORT_FAILED', response.status === 403 ? 'ไม่มีสิทธิ์ดาวน์โหลดแบบฟอร์มนี้' : 'Export failed');
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = kind === 'profile' ? `leave-profile-template.${format}` : `leave-entitlement-template-${year}.${format}`;
  link.click();
  URL.revokeObjectURL(url);
}

async function downloadReport(kind: 'personal' | 'organization' | 'leave-monthly', year: number, month: number, format: 'pdf' | 'xlsx'): Promise<void> {
  const token = getAccessToken();
  const response = await fetch(
    `${API_BASE}/reports/${kind}/export?year=${year}&month=${month}&format=${format}`,
    { headers: token ? { Authorization: `Bearer ${token}` } : {} },
  );
  if (!response.ok) {
    throw new ApiError(
      response.status,
      'EXPORT_FAILED',
      response.status === 403 ? 'ไม่มีสิทธิ์ส่งออกรายงานนี้' : 'Export failed',
    );
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `attendance-${kind === 'organization' ? 'org-' : ''}${year + 543}-${String(month).padStart(2, '0')}.${format}`;
  link.click();
  URL.revokeObjectURL(url);
}
