import React, { useState, useEffect } from 'react';
import { Calendar, Check, X, Clock, MessageSquare, FileText, Search, Filter } from 'lucide-react';
import { leaveService, LeaveRequest } from '../services/leaveService';
import { staffService } from '../services/staffService';
import LeaveTimeline from './LeaveTimeline';
import WeekoffSwapPanel from './WeekoffSwapPanel';
import { StatTile, EmptyState, ErrorState } from './ui/PageShell';
import { SkeletonList } from './ui/Skeleton';


interface LeaveManagementProps {
  userRole: 'admin' | 'manager' | 'supervisor' | 'floor_supervisor' | 'statutory_admin';
  userLocation?: string;
  userName?: string;
  userFloor?: string;
  /** When provided, only leaves belonging to these staff ids are shown (statutory scope). */
  allowedStaffIds?: Set<string>;
}

const leaveTypeLabels: Record<string, string> = {
  casual: 'Casual Leave',
  sick: 'Sick Leave',
  personal: 'Personal Leave',
  emergency: 'Emergency',
  other: 'Other',
};

const statusColors: Record<string, string> = {
  pending: 'bg-amber-500/10 text-amber-600 border-amber-500/20',
  approved: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20',
  rejected: 'bg-red-500/10 text-red-600 border-red-500/20',
  postponed: 'bg-blue-500/10 text-blue-600 border-blue-500/20',
};

const LeaveManagement: React.FC<LeaveManagementProps> = ({ userRole, userLocation, userName, userFloor, allowedStaffIds }) => {
  const userZone = userFloor;
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'all' | 'pending' | 'approved' | 'rejected' | 'postponed'>('all');
  const [actionModal, setActionModal] = useState<{ leave: LeaveRequest; action: string } | null>(null);
  const [comment, setComment] = useState('');
  const [processing, setProcessing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFrom, setDateFrom] = useState(() => new Date().toISOString().split('T')[0]);
  const [dateTo, setDateTo] = useState(() => new Date().toISOString().split('T')[0]);
  const [dateFilterEnabled, setDateFilterEnabled] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [locationFilter, setLocationFilter] = useState<string>('all');
  const [floorFilter, setFloorFilter] = useState<string>('all');
  const [staffMeta, setStaffMeta] = useState<Record<string, { location: string; floor?: string }>>({});

  const [error, setError] = useState<string | null>(null);
  const [planDay, setPlanDay] = useState(0);

  const loadLeaves = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = userRole === 'admin'
        ? await leaveService.getAll()
        : await leaveService.getByLocation(userLocation || '');
      setLeaves(data);
    } catch (err) {
      console.error('Error loading leaves:', err);
      setError((err as Error)?.message || 'Could not load leave requests.');
    } finally {
      setLoading(false);
    }
  };

  // Load this client's own leave rules (entitlements, notice periods) once.
  useEffect(() => {
    import('../services/statutoryPolicyService')
      .then(m => m.statutoryPolicyService.primeFromDb())
      .catch(() => undefined);
  }, []);

  useEffect(() => { loadLeaves(); }, [userRole, userLocation]);

  useEffect(() => {
    staffService.getAll().then(list => {
      const map: Record<string, { location: string; floor?: string }> = {};
      list.filter(s => s.isActive !== false).forEach(s => { map[s.id] = { location: s.location, floor: s.floor }; });
      setStaffMeta(map);
    }).catch(() => {});
  }, []);

  const leaveBranch = (l: LeaveRequest) => staffMeta[l.staffId]?.location || l.location;
  const leaveZone = (l: LeaveRequest) => staffMeta[l.staffId]?.floor || '';
  const leaveLocation = leaveBranch;
  const leaveFloor = leaveZone;

  const locationOptions = Array.from(new Set(leaves.map(leaveLocation).filter(Boolean))).sort();
  const floorOptions = Array.from(new Set(
    leaves
      .filter(l => locationFilter === 'all' || leaveLocation(l) === locationFilter)
      .map(leaveFloor)
      .filter(Boolean)
  )).sort();

  const handleAction = async () => {
    if (!actionModal) return;
    setProcessing(true);
    const success = await leaveService.updateStatus(
      actionModal.leave.id,
      actionModal.action,
      comment,
      userName || (userRole === 'admin' ? 'Admin' : `${userLocation} Manager`),
      userRole,
      actionModal.leave
    );
    if (success) {
      await loadLeaves();
      setActionModal(null);
      setComment('');
    }
    setProcessing(false);
  };

  // For supervisor/floor_supervisor, auto-scope leaves to their floor
  const scopedLeaves = React.useMemo(() => {
    const base = allowedStaffIds ? leaves.filter(l => allowedStaffIds.has(l.staffId)) : leaves;
    if ((userRole === 'supervisor' || userRole === 'floor_supervisor') && userFloor) {
      return base.filter(l => {
        const staffZone = staffMeta[l.staffId]?.floor;
        // Only show leaves from staff on the supervisor's floor
        return staffZone === userFloor;
      });
    }
    return base;
  }, [leaves, staffMeta, userRole, userFloor, allowedStaffIds]);

  const filtered = scopedLeaves.filter(l => {
    // Status filter
    if (filter !== 'all' && l.status !== filter) return false;
    
    // Search filter
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      if (!l.staffName.toLowerCase().includes(q) && !l.location.toLowerCase().includes(q)) return false;
    }
    
    // Branch / floor filters (UI dropdowns — on top of auto-scope)
    if (locationFilter !== 'all' && leaveLocation(l) !== locationFilter) return false;
    if (floorFilter !== 'all' && leaveFloor(l) !== floorFilter) return false;

    // Date filter
    if (dateFilterEnabled) {
      const leaveStart = l.leaveDate;
      const leaveEnd = l.leaveEndDate || l.leaveDate;
      if (leaveEnd < dateFrom || leaveStart > dateTo) return false;
    }
    
    return true;
  });

  const pendingCount = scopedLeaves.filter(l => l.status === 'pending').length;

  const clearDateFilter = () => {
    setDateFilterEnabled(false);
  };

  const resetToToday = () => {
    const today = new Date().toISOString().split('T')[0];
    setDateFrom(today);
    setDateTo(today);
    setDateFilterEnabled(true);
  };

  const stats = {
    total: filtered.length,
    pending: filtered.filter(l => l.status === 'pending').length,
    approved: filtered.filter(l => l.status === 'approved').length,
    rejected: filtered.filter(l => l.status === 'rejected').length,
    postponed: filtered.filter(l => l.status === 'postponed').length,
    thisMonth: filtered.filter(l => {
      const d = new Date(l.leaveDate);
      const now = new Date();
      return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
    }).length,
  };

  return (
    <div className="p-4 sm:p-6 space-y-6 max-w-6xl mx-auto">
      <section className="zh-hero rounded-3xl p-6 sm:p-8 relative overflow-hidden">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs tracking-[0.2em] uppercase opacity-80">Leave requests</p>
            <h1 className="text-2xl sm:text-3xl font-extrabold mt-1 flex items-center gap-2"><FileText size={24} /> Leave Management</h1>
            <p className="mt-2 opacity-90">{userRole === 'admin' ? 'All branches' : userLocation || 'Your branch'}</p>
          </div>
          <button onClick={loadLeaves} className="zh-hero-chip rounded-2xl px-4 py-2 text-sm font-semibold active:scale-95 transition">Refresh</button>
        </div>
        <div className="mt-4 inline-flex items-center gap-2 rounded-2xl px-4 py-2 text-sm zh-hero-chip">
          <Clock size={16} /> {stats.pending} waiting for your approval
        </div>
        <div className="zh-hero-orb" aria-hidden />
      </section>

      {userRole !== 'statutory_admin' && <WeekoffSwapPanel canDecide={userRole === 'admin' || userRole === 'manager'} />}

      {/* Stats Overview */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        <StatTile label="Total" value={stats.total} onClick={() => setFilter('all')} active={filter === 'all'} />
        <StatTile label="Pending" value={stats.pending} tone="warning" onClick={() => setFilter('pending')} active={filter === 'pending'} />
        <StatTile label="Approved" value={stats.approved} tone="success" onClick={() => setFilter('approved')} active={filter === 'approved'} />
        <StatTile label="Rejected" value={stats.rejected} tone="danger" onClick={() => setFilter('rejected')} active={filter === 'rejected'} />
        <StatTile label="Postponed" value={stats.postponed} tone="primary" onClick={() => setFilter('postponed')} active={filter === 'postponed'} />
        <StatTile label="This Month" value={stats.thisMonth} tone="info" />
      </div>

      {/* Search & Date Filters */}
      <div className="bg-[var(--bg-card)] border border-[var(--glass-border)] rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          {/* Search */}
          <div className="relative flex-1">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              placeholder="Search by staff name or location..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-primary)] text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
            />
          </div>

          {/* Mobile Filter Toggle Button */}
          <button
            type="button"
            onClick={() => setShowFilters(!showFilters)}
            className="sm:hidden flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[var(--glass-bg)] border border-[var(--glass-border)] text-xs font-semibold text-[var(--text-primary)] hover:bg-white/10 transition-colors shrink-0"
          >
            <Filter size={14} />
            <span>{showFilters ? 'Hide' : 'Filters'}</span>
          </button>
        </div>

        <div className={`${showFilters ? 'block' : 'hidden sm:block'} space-y-3 pt-2 sm:pt-0 border-t sm:border-0 border-[var(--glass-border)]`}>
          {/* Date range */}
          <div className="flex items-center gap-2 flex-wrap">
            <label className="text-xs text-[var(--text-muted)] whitespace-nowrap">From:</label>
            <input
              type="date"
              value={dateFrom}
              onChange={e => { setDateFrom(e.target.value); setDateFilterEnabled(true); }}
              className="px-2 py-1.5 rounded-lg border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-primary)] text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
            />
            <label className="text-xs text-[var(--text-muted)] whitespace-nowrap">To:</label>
            <input
              type="date"
              value={dateTo}
              onChange={e => { setDateTo(e.target.value); setDateFilterEnabled(true); }}
              className="px-2 py-1.5 rounded-lg border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-primary)] text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
            />
            {dateFilterEnabled ? (
              <button onClick={clearDateFilter} className="px-2 py-1.5 rounded-lg text-xs font-semibold bg-red-500/10 text-red-500 border border-red-500/20 hover:bg-red-500/20 transition-colors">
                Clear Date
              </button>
            ) : (
              <button onClick={resetToToday} className="px-2 py-1.5 rounded-lg text-xs font-semibold bg-indigo-500/10 text-indigo-500 border border-indigo-500/20 hover:bg-indigo-500/20 transition-colors">
                Today
              </button>
            )}
          </div>

          {/* Branch & Zone filters */}
          <div className="flex items-center gap-2 flex-wrap">
            <label className="text-xs text-[var(--text-muted)] whitespace-nowrap">Branch:</label>
            <select
              value={locationFilter}
              onChange={e => { setLocationFilter(e.target.value); setFloorFilter('all'); }}
              className="px-2 py-1.5 rounded-lg border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-primary)] text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
            >
              <option value="all">All Branchs</option>
              {locationOptions.map(loc => <option key={loc} value={loc}>{loc}</option>)}
            </select>
            <label className="text-xs text-[var(--text-muted)] whitespace-nowrap">Zone:</label>
            <select
              value={floorFilter}
              onChange={e => setFloorFilter(e.target.value)}
              className="px-2 py-1.5 rounded-lg border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-primary)] text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
            >
              <option value="all">All Zones</option>
              {floorOptions.map(f => <option key={f} value={f}>{f}</option>)}
            </select>
            {(locationFilter !== 'all' || floorFilter !== 'all') && (
              <button
                onClick={() => { setLocationFilter('all'); setFloorFilter('all'); }}
                className="px-2 py-1.5 rounded-lg text-xs font-semibold bg-red-500/10 text-red-500 border border-red-500/20 hover:bg-red-500/20 transition-colors"
              >
                Clear
              </button>
            )}
          </div>

          {/* Status filter */}
          <div className="flex gap-2 flex-wrap">
            {(['all', 'pending', 'approved', 'rejected', 'postponed'] as const).map(f => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                  filter === f
                    ? 'bg-indigo-500 text-white border-indigo-500'
                    : 'bg-[var(--bg-card)] text-[var(--text-secondary)] border-[var(--glass-border)] hover:border-indigo-400/30'
                }`}
              >
                {f.charAt(0).toUpperCase() + f.slice(1)}
                {f === 'pending' && pendingCount > 0 && (
                  <span className="ml-1 px-1.5 py-0.5 rounded-full bg-red-500 text-white text-[10px]">{pendingCount}</span>
                )}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Who is on leave today — grouped by branch and zone */}
      {!loading && !error && (() => {
        const today = new Date().toISOString().split('T')[0];
        const onLeave = scopedLeaves.filter(l => l.status === 'approved' && l.leaveDate <= today && (l.leaveEndDate || l.leaveDate) >= today);
        const groups: Record<string, Record<string, LeaveRequest[]>> = {};
        onLeave.forEach(l => {
          const b = leaveBranch(l) || 'Unassigned';
          const z = leaveZone(l) || 'No zone';
          ((groups[b] ||= {})[z] ||= []).push(l);
        });
        return (
          <div className="bg-[var(--bg-card)] border border-[var(--glass-border)] rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm text-[var(--text-primary)] flex items-center gap-2"><Calendar size={16} className="text-indigo-500" /> On leave today</h3>
              <span className="px-2.5 py-1 rounded-full bg-indigo-500/10 text-indigo-500 text-xs font-bold">{onLeave.length}</span>
            </div>
            {onLeave.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">Everyone is in today.</p>
            ) : Object.entries(groups).map(([branch, zones]) => (
              <div key={branch} className="space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">{branch}</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {Object.entries(zones).map(([zone, list]) => (
                    <div key={zone} className="rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-3">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-semibold text-[var(--text-primary)]">{zone}</span>
                        <span className="text-[11px] text-[var(--text-muted)]">{list.length} away</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {list.map(l => (
                          <span key={l.id} className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[var(--bg-card)] border border-[var(--glass-border)] text-xs">
                            <span className="w-5 h-5 rounded-md bg-indigo-500/15 text-indigo-500 flex items-center justify-center font-bold text-[10px]">{l.staffName.charAt(0)}</span>
                            <span className="font-medium text-[var(--text-primary)]">{l.staffName}</span>
                            <span className="text-[10px] text-[var(--text-muted)]">{leaveTypeLabels[l.leaveType]?.split(' ')[0]}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        );
      })()}

      {/* Backup planner — strength vs leave for upcoming days */}
      {!loading && !error && (() => {
        const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() + i); return d.toISOString().split('T')[0]; });
        const day = days[planDay];
        const strength: Record<string, number> = {};
        Object.values(staffMeta).forEach(m => {
          if (userRole !== 'admin' && userLocation && m.location !== userLocation) return;
          const k = `${m.location}|${m.floor || 'No zone'}`; strength[k] = (strength[k] || 0) + 1;
        });
        const away = scopedLeaves.filter(l => (l.status === 'approved' || l.status === 'pending') && l.leaveDate <= day && (l.leaveEndDate || l.leaveDate) >= day);
        const rows: Record<string, { approved: LeaveRequest[]; pending: LeaveRequest[] }> = {};
        away.forEach(l => { const k = `${leaveBranch(l) || 'Unassigned'}|${leaveZone(l) || 'No zone'}`; (rows[k] ||= { approved: [], pending: [] })[l.status === 'approved' ? 'approved' : 'pending'].push(l); });
        const keys = Array.from(new Set([...Object.keys(rows)])).sort();
        const totalStrength = Object.values(strength).reduce((a, b) => a + b, 0);
        const totalAway = away.length;
        const label = (d: string, i: number) => i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : new Date(d + 'T00:00').toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit' });
        return (
          <div className="bg-[var(--bg-card)] border border-[var(--glass-border)] rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-bold text-sm text-[var(--text-primary)]">Backup planner</h3>
              <span className="text-xs text-[var(--text-muted)]">Strength {totalStrength} · Away {totalAway} · Available {Math.max(0, totalStrength - totalAway)}</span>
            </div>
            <div className="flex gap-1.5 overflow-x-auto no-scrollbar -mx-1 px-1">
              {days.map((d, i) => {
                const n = scopedLeaves.filter(l => (l.status === 'approved' || l.status === 'pending') && l.leaveDate <= d && (l.leaveEndDate || l.leaveDate) >= d).length;
                return (
                  <button key={d} onClick={() => setPlanDay(i)} className={`shrink-0 min-h-[40px] px-3 rounded-xl text-xs font-semibold border ${planDay === i ? 'bg-indigo-500 text-white border-indigo-500' : 'border-[var(--glass-border)] text-[var(--text-secondary)]'}`}>
                    {label(d, i)}{n > 0 && <span className="ml-1 opacity-80">({n})</span>}
                  </button>
                );
              })}
            </div>
            {keys.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">No leave on {label(day, planDay).toLowerCase()} — full strength.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {keys.map(k => {
                  const [branch, zone] = k.split('|');
                  const r = rows[k]; const str = strength[k] || 0; const short = r.approved.length + r.pending.length;
                  const pct = str ? short / str : 1;
                  return (
                    <div key={k} className="rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-3 space-y-2 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0"><p className="text-xs font-semibold text-[var(--text-primary)] truncate">{zone}</p><p className="text-[11px] text-[var(--text-muted)] truncate">{branch}</p></div>
                        <span className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] font-bold ${pct >= 0.25 ? 'bg-red-500/15 text-red-500' : 'bg-amber-500/15 text-amber-600'}`}>Short {short}/{str}</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {r.approved.map(l => <span key={l.id} className="px-2 py-1 rounded-lg text-xs bg-emerald-500/10 text-emerald-600">{l.staffName}</span>)}
                        {r.pending.map(l => <span key={l.id} className="px-2 py-1 rounded-lg text-xs bg-amber-500/10 text-amber-600">{l.staffName} · pending</span>)}
                      </div>
                      <p className="text-[11px] text-[var(--text-muted)]">Arrange {short} backup{short > 1 ? 's' : ''} (flex pool or another zone).</p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      {/* Leave List */}
      {loading ? (
        <SkeletonList rows={4} />
      ) : error ? (
        <ErrorState message={error} onRetry={loadLeaves} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<Calendar size={26} />}
          title="No leave requests found"
          description={dateFilterEnabled
            ? 'Try widening the date range or clearing the date filter to see older requests.'
            : 'Requests raised by staff from the portal appear here for approval.'}
          action={dateFilterEnabled ? (
            <button onClick={clearDateFilter} className="px-4 py-2 rounded-xl bg-[var(--primary-gradient)] text-[var(--on-primary)] text-sm font-semibold">
              Clear date filter
            </button>
          ) : undefined}
        />
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-[var(--text-muted)]">{filtered.length} result{filtered.length !== 1 ? 's' : ''}</p>
          {filtered.map(leave => (
            <div key={leave.id} className="bg-[var(--bg-card)] border border-[var(--glass-border)] rounded-2xl p-4 sm:p-5 shadow-[var(--shadow-soft)]">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="flex-1">
                  <div className="flex items-center gap-3 mb-2">
                    <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500 to-purple-600 flex items-center justify-center text-white font-bold text-sm">
                      {leave.staffName.charAt(0)}
                    </div>
                    <div>
                      <h4 className="font-bold text-[var(--text-primary)]">{leave.staffName}</h4>
                      <p className="text-xs text-[var(--text-muted)]">{leave.location}</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs mb-3">
                    <div>
                      <span className="text-[var(--text-muted)]">Date: </span>
                      <span className="font-semibold text-[var(--text-primary)]">
                        {new Date(leave.leaveDate).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                      </span>
                    </div>
                    {leave.leaveEndDate && (
                      <div>
                        <span className="text-[var(--text-muted)]">To: </span>
                        <span className="font-semibold text-[var(--text-primary)]">
                          {new Date(leave.leaveEndDate).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                        </span>
                      </div>
                    )}
                    <div>
                      <span className="text-[var(--text-muted)]">Type: </span>
                      <span className="font-semibold text-[var(--text-primary)]">{leaveTypeLabels[leave.leaveType]}</span>
                    </div>
                    <div>
                      <span className="text-[var(--text-muted)]">Applied: </span>
                      <span className="font-semibold text-[var(--text-primary)]">
                        {new Date(leave.createdAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}
                      </span>
                    </div>
                  </div>

                  <div className="bg-[var(--glass-bg)] border border-[var(--glass-border)] rounded-lg p-3 mb-2">
                    <p className="text-xs text-[var(--text-muted)] mb-0.5">Reason</p>
                    <p className="text-sm text-[var(--text-primary)]">{leave.reason}</p>
                  </div>

                  {leave.managerComment && (
                    <div className="bg-indigo-500/5 border border-indigo-500/20 rounded-lg p-3">
                      <p className="text-xs text-indigo-500 mb-0.5 flex items-center gap-1">
                        <MessageSquare size={12} /> {leave.reviewedBy}'s Comment
                      </p>
                      <p className="text-sm text-[var(--text-primary)]">{leave.managerComment}</p>
                    </div>
                  )}

                  <details className="mt-3">
                    <summary className="text-xs font-semibold text-indigo-500 cursor-pointer select-none">
                      Approval timeline
                      {(leave.requiredApprovalLevels || 1) > 1 && (
                        <span className="ml-1 text-[var(--text-muted)] font-normal">
                          (level {Math.min(leave.currentApprovalLevel || 1, leave.requiredApprovalLevels || 1)} of {leave.requiredApprovalLevels})
                        </span>
                      )}
                    </summary>
                    <div className="mt-3 pl-1">
                      <LeaveTimeline leave={leave} />
                    </div>
                  </details>
                </div>


                <div className="flex flex-col items-end gap-2">
                  <span className={`text-xs font-bold px-3 py-1.5 rounded-full border ${statusColors[leave.status]}`}>
                    {leave.status.charAt(0).toUpperCase() + leave.status.slice(1)}
                  </span>

                  {leave.status === 'pending' && (
                    <div className="flex gap-1.5 mt-1">
                      <button
                        onClick={() => { setActionModal({ leave, action: 'approved' }); setComment(''); }}
                        className="px-3 py-1.5 rounded-lg bg-emerald-500 text-white text-xs font-semibold hover:bg-emerald-600 transition-colors flex items-center gap-1"
                      >
                        <Check size={14} /> Approve {(leave.requiredApprovalLevels || 1) > 1 ? `(L${leave.currentApprovalLevel || 1}/${leave.requiredApprovalLevels})` : ''}
                      </button>
                      <button
                        onClick={() => { setActionModal({ leave, action: 'rejected' }); setComment(''); }}
                        className="px-3 py-1.5 rounded-lg bg-red-500 text-white text-xs font-semibold hover:bg-red-600 transition-colors flex items-center gap-1"
                      >
                        <X size={14} /> Reject
                      </button>
                      <button
                        onClick={() => { setActionModal({ leave, action: 'postponed' }); setComment(''); }}
                        className="px-3 py-1.5 rounded-lg bg-blue-500 text-white text-xs font-semibold hover:bg-blue-600 transition-colors flex items-center gap-1"
                      >
                        <Clock size={14} /> Postpone
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Action Modal */}
      {actionModal && (
        <div className="modal-overlay" onClick={() => setActionModal(null)}>
          <div className="bg-[var(--bg-card)] border border-[var(--glass-border)] rounded-2xl p-6 w-full max-w-md shadow-xl" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-bold text-[var(--text-primary)] mb-1">
              {actionModal.action === 'approved' ? '✅ Approve' : actionModal.action === 'rejected' ? '❌ Reject' : '⏸ Postpone'} Leave
            </h3>
            <p className="text-sm text-[var(--text-muted)] mb-4">
              {actionModal.leave.staffName} - {leaveTypeLabels[actionModal.leave.leaveType]}
            </p>

            <textarea
              value={comment}
              onChange={e => setComment(e.target.value)}
              placeholder="Add a comment (optional)"
              rows={3}
              className="w-full rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-primary)] p-3 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/50 resize-none"
            />

            <div className="flex gap-3 mt-4">
              <button
                onClick={() => setActionModal(null)}
                className="flex-1 py-2.5 rounded-xl border border-[var(--glass-border)] text-[var(--text-secondary)] font-semibold text-sm hover:bg-[var(--glass-bg)] transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleAction}
                disabled={processing}
                className={`flex-1 py-2.5 rounded-xl text-white font-semibold text-sm transition-colors disabled:opacity-50 ${
                  actionModal.action === 'approved' ? 'bg-emerald-500 hover:bg-emerald-600' :
                  actionModal.action === 'rejected' ? 'bg-red-500 hover:bg-red-600' :
                  'bg-blue-500 hover:bg-blue-600'
                }`}
              >
                {processing ? 'Processing...' : 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default LeaveManagement;
