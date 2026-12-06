import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { calculateAttendanceStatus, resolveActiveRule } from '../utils/attendanceRules';
it('server and frontend attendance rules stay identical', () => {
 const source = readFileSync('src/utils/attendanceRules.ts','utf8').replace("import { parseHHMM, minutesBetween } from '../services/shiftService';",'').replace("import { type Staff, type Designation, type BranchDesignationShiftConfig } from '../types';",'');
 const server = readFileSync('supabase/functions/_shared/attendanceRules.ts','utf8').split('// BEGIN SYNCED RULES\n')[1];
 expect(server).toBe(source);
});
it('arriving after an absence marking uses configured rules, not the old absence', () => {
 const rules = resolveActiveRule({shift:'Both'} as any).rules;
 expect(calculateAttendanceStatus('10:00', null, rules, 660).status).toBe('Pending Full Day');
 expect(calculateAttendanceStatus('14:00', null, rules, 840).status).toBe('Half Day');
});
it('evening verification uses company local minutes, not the server timezone', () => {
 const rules = resolveActiveRule({shift:'Both'} as any).rules;
 expect(calculateAttendanceStatus('10:00',null,rules,1080).status).toBe('Present');
 expect(calculateAttendanceStatus('10:00',null,rules,1079).status).toBe('Pending Full Day');
});
