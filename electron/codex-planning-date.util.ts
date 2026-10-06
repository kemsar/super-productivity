import { CodexPlanningRequest } from './shared-with-frontend/codex-planning.model';

export const getPlanningDayCount = (horizon: CodexPlanningRequest['horizon']): number =>
  horizon === 'day' ? 1 : horizon === 'week' ? 7 : 31;

export const addPlanningDays = (day: string, count: number): string => {
  const date = new Date(`${day}T12:00:00`);
  date.setDate(date.getDate() + count);
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const dateOfMonth = `${date.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${dateOfMonth}`;
};
