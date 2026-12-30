import React, { useEffect, useMemo, useState } from 'react';
import momoLogo from "./assets/company-logo.png";
import {
  LayoutDashboard, Users, PhoneCall, CalendarClock, ListTodo,
  CalendarDays, ChartNoAxesCombined, Settings, LogOut, Plus,
  Search, Bell, Menu, X, CheckCircle2, Clock3, AlertTriangle,
  Building2, ArrowUpRight, RefreshCw, UserRound, ClipboardList
} from 'lucide-react';

const API = (
  import.meta.env.VITE_API_URL ||
  (import.meta.env.DEV ? 'http://127.0.0.1:5000/api' : '/api')
)
  .trim()
  .replace(/\/+$/, '');

function apiUrl(path: string): string {
  return `${API}/${path.replace(/^\/+/, '')}`;
}

type User = {
  id: number;
  name: string;
  email: string;
  role: string;
};

type Client = {
  id: number;
  business_name: string;
  contact_name: string;
  phone: string;
  email: string;
  city: string;
  service: string;
  status: string;
  assigned_to: number;
};

type Followup = {
  id: number;
  client_id: number;
  client_name: string;
  phone: string;
  title: string;
  scheduled_at: string;
  status: string;
  notes: string;
};

type Task = {
  id: number;
  title: string;
  description: string;
  due_at: string;
  status: string;
  priority: string;
};

function safeUserName(value: unknown, fallback = 'User'): string {
  return typeof value === 'string' && value.trim()
    ? value.trim()
    : fallback;
}

// Safely convert API responses into arrays.
function toArray(value: any, ...keys: string[]): any[] {
  if (Array.isArray(value)) {
    return value;
  }

  if (!value || typeof value !== 'object') {
    return [];
  }

  for (const key of keys) {
    if (Array.isArray(value[key])) {
      return value[key];
    }
  }

  if (value.data !== undefined) {
    return toArray(value.data, ...keys);
  }

  if (value.results !== undefined) {
    return toArray(value.results, ...keys);
  }

  return [];
}

function App() {
  const [token, setToken] = useState(
    localStorage.getItem('momo_token') || ''
  );

  const [user, setUser] = useState<User | null>(null);
  const [page, setPage] = useState('Dashboard');
  const [sidebar, setSidebar] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const [clients, setClients] = useState<Client[]>([]);
  const [followups, setFollowups] = useState<Followup[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [summary, setSummary] = useState<any>({});
  const [notifications, setNotifications] = useState<any[]>([]);

  const [query, setQuery] = useState('');

  const [showClient, setShowClient] = useState(false);
  const [showTask, setShowTask] = useState(false);
  const [showFollowup, setShowFollowup] = useState(false);
  const [showCall, setShowCall] = useState(false);
  const [showEmployee, setShowEmployee] = useState(false);

  const [employees, setEmployees] = useState<User[]>([]);
  const [selectedClient, setSelectedClient] = useState('');

  const headers = () => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`
  });

  async function api(path: string, options: any = {}) {
    const response = await fetch(API + path, {
      ...options,
      headers: {
        ...headers(),
        ...(options.headers || {})
      }
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(
        data.error || data.message || `Request failed (${response.status})`
      );
    }

    return data;
  }

  // Load all dashboard data safely.
  async function load() {
    try {
      const [c, f, t, s, n] = await Promise.all([
        api('/clients'),
        api('/followups'),
        api('/tasks'),
        api('/dashboard/summary'),
        api('/notifications')
      ]);

      setClients(
        toArray(c, 'clients', 'items', 'results', 'data')
      );

      setFollowups(
        toArray(f, 'followups', 'items', 'results', 'data')
      );

      setTasks(
        toArray(t, 'tasks', 'items', 'results', 'data')
      );

      setSummary(
        s && typeof s === 'object' && !Array.isArray(s)
          ? (s.data && typeof s.data === 'object' && !Array.isArray(s.data)
              ? s.data
              : s)
          : {}
      );

      setNotifications(
        toArray(n, 'notifications', 'items', 'results', 'data')
      );

      if (user?.role === 'admin') {
        const employeesData = await api('/users');

        setEmployees(
          toArray(employeesData, 'users', 'items', 'results', 'data')
        );
      }
    } catch (e: any) {
      setError(e.message || 'Unable to load dashboard data');
    }
  }

  // Verify logged-in user.
  useEffect(() => {
    if (!token) {
      setUser(null);
      return;
    }

    api('/auth/me')
      .then((u: any) => {
        setUser({
          ...u,
          name: safeUserName(u?.name, u?.email || 'User'),
          role: u?.role || 'employee'
        });
      })
      .catch(() => {
        localStorage.removeItem('momo_token');
        setToken('');
        setUser(null);
      });
  }, [token]);

  // Initial load and automatic refresh.
  useEffect(() => {
    if (!user) return;

    load();

    const id = setInterval(load, 30000);

    return () => clearInterval(id);
  }, [user]);

  // Browser notification permission.
  useEffect(() => {
    if (
      'Notification' in window &&
      Notification.permission === 'default'
    ) {
      Notification.requestPermission();
    }
  }, []);

  // Show new browser notifications.
  useEffect(() => {
    if (
      !('Notification' in window) ||
      Notification.permission !== 'granted'
    ) {
      return;
    }

    const seen = Number(
      sessionStorage.getItem('momo_last_notification') || 0
    );

    const fresh = notifications.filter(
      n =>
        Number(n.id) > seen &&
        n.channel === 'browser'
    );

    fresh.forEach(n => {
      new Notification('MOMO reminder', {
        body: n.message || 'You have a new reminder'
      });
    });

    if (fresh.length) {
      sessionStorage.setItem(
        'momo_last_notification',
        String(Math.max(...fresh.map(n => Number(n.id))))
      );
    }
  }, [notifications]);

  // Login.
  async function login(e: any) {
    e.preventDefault();

    setLoading(true);
    setError('');

    try {
      const response = await fetch(API + '/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          email: e.target.email.value,
          password: e.target.password.value
        })
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(data.error || data.message || 'Login failed');
      }

      if (!data.access_token || !data.user) {
        throw new Error('Invalid login response from server');
      }

      localStorage.setItem('momo_token', data.access_token);

      setToken(data.access_token);

      setUser({
        ...data.user,
        name: safeUserName(
          data.user?.name,
          data.user?.email || 'User'
        ),
        role: data.user?.role || 'employee'
      });
    } catch (e: any) {
      setError(e.message || 'Login failed');
    } finally {
      setLoading(false);
    }
  }

  // Logout.
  function logout() {
    localStorage.removeItem('momo_token');
    sessionStorage.removeItem('momo_last_notification');

    setToken('');
    setUser(null);

    setClients([]);
    setFollowups([]);
    setTasks([]);
    setEmployees([]);
    setNotifications([]);
    setSummary({});
  }

  // Common form submission.
  async function submit(
    e: any,
    endpoint: string,
    close: () => void,
    method = 'POST'
  ) {
    e.preventDefault();

    const form = e.currentTarget as HTMLFormElement;
    const formData = new FormData(form);
    const data = Object.fromEntries(formData.entries());

    try {
      await api(endpoint, {
        method,
        body: JSON.stringify(data)
      });

      form.reset();
      close();

      await load();
    } catch (e: any) {
      setError(e.message || 'Unable to save information');
    }
  }

  // Safe derived data.
  const today = useMemo(
    () =>
      followups.filter(
        f =>
          new Date(f.scheduled_at).toDateString() ===
            new Date().toDateString() &&
          f.status === 'pending'
      ),
    [followups]
  );

  const overdue = useMemo(
    () =>
      followups.filter(
        f =>
          new Date(f.scheduled_at) < new Date() &&
          f.status === 'pending'
      ),
    [followups]
  );

  const nav = [
    ['Dashboard', LayoutDashboard],
    ['Clients / Leads', Users],
    ['Call History', PhoneCall],
    ['Follow-ups', CalendarClock],
    ['My Tasks', ListTodo],
    ['Calendar', CalendarDays],
    ['Employees', UserRound],
    ['Reports', ChartNoAxesCombined],
    ['Settings', Settings]
  ] as const;

  const visibleClients = clients.filter(c =>
    (
      (c.business_name || '') +
      ' ' +
      (c.contact_name || '') +
      ' ' +
      (c.phone || '')
    )
      .toLowerCase()
      .includes(query.toLowerCase())
  );

  // Login screen.
  if (!token || !user) {
    return (
      <div className="login-wrap">
        <div className="login-card">
          <img
           src={momoLogo}
           alt="MOMO IT TECHNOLOGIES"
           className="company-logo"
          />

          <div className="eyebrow">
            MOMO IT TECHNOLOGIES
          </div>

          <h1>Welcome back</h1>

          <p>
            Sign in to manage clients, tasks and follow-ups.
          </p>

          {error && <div className="error">{error}</div>}

          <form onSubmit={login}>
            <label>Email address</label>

            <input
              name="email"
              type="email"
              placeholder="admin@momo.local"
              required
            />

            <label>Password</label>

            <input
              name="password"
              type="password"
              placeholder="Enter password"
              required
            />

            <button
              className="primary full"
              disabled={loading}
            >
              {loading
                ? 'Signing in…'
                : 'Sign in to workspace'}
            </button>
          </form>

          <small>
            Secure team workspace · Task & Follow-up Manager
          </small>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">

      {/* Sidebar */}
      <aside className={`sidebar ${sidebar ? 'open' : ''}`}>

        <div className="brand">
          <img
           src={momoLogo}
           alt="MOMO IT TECHNOLOGIES"
           className="company-logo"
          />

          <div>
            <b>MOMO WORKSPACE</b>
            <small>Task & Follow-up Manager</small>
          </div>

          <button
            className="icon-btn mobile-close"
            onClick={() => setSidebar(false)}
          >
            <X />
          </button>
        </div>

        <div className="workspace-label">
          WORKSPACE
        </div>

        {nav.slice(0, 6).map(([name, Icon]) => (
          <button
            key={name}
            className={`nav-item ${page === name ? 'active' : ''}`}
            onClick={() => {
              setPage(name);
              setSidebar(false);
            }}
          >
            <Icon size={18} />

            {name}

            {name === 'Follow-ups' && overdue.length > 0 && (
              <span className="nav-count">
                {overdue.length}
              </span>
            )}
          </button>
        ))}

        <div className="workspace-label">
          MANAGEMENT
        </div>

        {nav.slice(6).map(([name, Icon]) => (
          <button
            key={name}
            className={`nav-item ${page === name ? 'active' : ''}`}
            onClick={() => {
              setPage(name);
              setSidebar(false);
            }}
          >
            <Icon size={18} />
            {name}
          </button>
        ))}

        <div className="sidebar-bottom">
          <div className="profile-mini">

            <div className="avatar">
              {safeUserName(
                user?.name,
                user?.email || 'U'
              ).slice(0, 1).toUpperCase()}
            </div>

            <div>
              <b>{user.name}</b>
              <small>{user.role}</small>
            </div>

            <button
              className="icon-btn"
              onClick={logout}
              title="Sign out"
            >
              <LogOut size={17} />
            </button>

          </div>
        </div>
      </aside>

      {/* Main content */}
      <main className="main">

        {/* Header */}
        <header className="topbar">

          <button
            className="icon-btn menu-btn"
            onClick={() => setSidebar(true)}
          >
            <Menu />
          </button>

          <div>
            <div className="eyebrow">
              MOMO IT TECHNOLOGIES / WORKSPACE
            </div>

            <h2>{page}</h2>
          </div>

          <div className="top-actions">

            <span className="date-label">
              {new Date().toLocaleDateString('en-IN', {
                weekday: 'short',
                day: 'numeric',
                month: 'short',
                year: 'numeric'
              })}
            </span>

            <button
              className="icon-btn notification-btn"
              onClick={() => setPage('Follow-ups')}
            >
              <Bell size={19} />
              {overdue.length > 0 && <i />}
            </button>

            <div className="avatar">
              {safeUserName(
                user?.name,
                user?.email || 'U'
              ).slice(0, 1).toUpperCase()}
            </div>

          </div>
        </header>

        {error && (
          <div
            className="error toast"
            onClick={() => setError('')}
          >
            {error} <X size={15} />
          </div>
        )}

        {/* Dashboard */}
        {page === 'Dashboard' && (
          <>
            <section className="welcome">

              <div>
                <div className="eyebrow light">
                  YOUR WORKDAY, ORGANIZED
                </div>

                <h1>
                  Good {
                    new Date().getHours() < 12
                      ? 'morning'
                      : new Date().getHours() < 17
                        ? 'afternoon'
                        : 'evening'
                  }, {
                    safeUserName(
                      user?.name,
                      user?.email || 'there'
                    ).split(' ')[0]
                  }.
                </h1>

                <p>
                  Here’s what needs your attention today.
                </p>
              </div>

              <button
                className="light-btn"
                onClick={() => setShowClient(true)}
              >
                <Plus size={17} /> Add client
              </button>

            </section>

            <div className="stats-grid">

              <Stat
                icon={<Building2 />}
                label="Total clients"
                value={summary.clients || 0}
                tone="green"
              />

              <Stat
                icon={<CalendarClock />}
                label="Today's follow-ups"
                value={summary.followups_today || 0}
                tone="blue"
              />

              <Stat
                icon={<AlertTriangle />}
                label="Overdue follow-ups"
                value={summary.overdue || 0}
                tone="orange"
              />

              <Stat
                icon={<CheckCircle2 />}
                label="Pending tasks"
                value={summary.tasks_pending || 0}
                tone="purple"
              />

            </div>

            <div className="content-grid">

              <section className="panel">

                <div className="panel-head">
                  <div>
                    <h3>Today's follow-ups</h3>
                    <p>Client calls scheduled for today</p>
                  </div>

                  <button
                    className="text-btn"
                    onClick={() => setPage('Follow-ups')}
                  >
                    View all <ArrowUpRight size={15} />
                  </button>
                </div>

                {today.length ? (
                  today.map(f => (
                    <FollowupRow
                      key={f.id}
                      f={f}
                      onDone={async () => {
                        try {
                          await api('/followups/' + f.id, {
                            method: 'PATCH',
                            body: JSON.stringify({
                              status: 'completed'
                            })
                          });

                          await load();
                        } catch (e: any) {
                          setError(e.message);
                        }
                      }}
                    />
                  ))
                ) : (
                  <Empty
                    icon={<CalendarClock />}
                    title="No follow-ups scheduled today"
                    text="Add a follow-up after your next client conversation."
                  />
                )}

              </section>

              <section className="panel">

                <div className="panel-head">
                  <div>
                    <h3>Tasks to complete</h3>
                    <p>Your current task list</p>
                  </div>

                  <button
                    className="text-btn"
                    onClick={() => setShowTask(true)}
                  >
                    + Add task
                  </button>
                </div>

                {tasks
                  .filter(t => t.status !== 'completed')
                  .slice(0, 5)
                  .map(t => (
                    <TaskRow
                      key={t.id}
                      task={t}
                      onDone={async () => {
                        try {
                          await api('/tasks/' + t.id, {
                            method: 'PATCH',
                            body: JSON.stringify({
                              status: 'completed'
                            })
                          });

                          await load();
                        } catch (e: any) {
                          setError(e.message);
                        }
                      }}
                    />
                  ))}

                {!tasks.filter(
                  t => t.status !== 'completed'
                ).length && (
                  <Empty
                    icon={<ListTodo />}
                    title="All caught up"
                    text="Create a task to get started."
                  />
                )}

              </section>
            </div>
          </>
        )}

        {/* Clients */}
        {page === 'Clients / Leads' && (
          <section className="panel page-panel">

            <div className="panel-head">
              <div>
                <h3>Clients & leads</h3>
                <p>
                  Manage your business contacts and opportunities.
                </p>
              </div>

              <button
                className="primary"
                onClick={() => setShowClient(true)}
              >
                <Plus size={16} /> Add client
              </button>
            </div>

            <div className="toolbar">

              <div className="search">
                <Search size={17} />

                <input
                  placeholder="Search business, contact or phone"
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                />
              </div>

              <button
                className="secondary"
                onClick={load}
              >
                <RefreshCw size={15} /> Refresh
              </button>

            </div>

            <div className="table-wrap">

              <table>
                <thead>
                  <tr>
                    <th>BUSINESS</th>
                    <th>CONTACT</th>
                    <th>SERVICE</th>
                    <th>LOCATION</th>
                    <th>STATUS</th>
                    <th>ACTION</th>
                  </tr>
                </thead>

                <tbody>
                  {visibleClients.map(c => (
                    <tr key={c.id}>

                      <td>
                        <b>{c.business_name}</b>
                        <small>{c.phone || 'No phone'}</small>
                      </td>

                      <td>{c.contact_name || '—'}</td>
                      <td>{c.service || '—'}</td>
                      <td>{c.city || '—'}</td>

                      <td>
                        <span className="status">
                          {c.status}
                        </span>
                      </td>

                      <td>
                        <button
                          className="small-btn"
                          onClick={() => {
                            setSelectedClient(String(c.id));
                            setShowCall(true);
                          }}
                        >
                          <PhoneCall size={14} /> Log call
                        </button>
                      </td>

                    </tr>
                  ))}
                </tbody>
              </table>

              {!visibleClients.length && (
                <Empty
                  icon={<Users />}
                  title="No clients found"
                  text="Add your first client to start tracking conversations."
                />
              )}

            </div>
          </section>
        )}

        {/* Follow-ups */}
        {page === 'Follow-ups' && (
          <section className="panel page-panel">

            <div className="panel-head">
              <div>
                <h3>Follow-up schedule</h3>
                <p>Upcoming and overdue client callbacks.</p>
              </div>

              <button
                className="primary"
                onClick={() => setShowFollowup(true)}
              >
                <Plus size={16} /> Schedule follow-up
              </button>
            </div>

            <h4 className="subhead">
              Overdue · {overdue.length}
            </h4>

            {overdue.map(f => (
              <FollowupRow
                key={f.id}
                f={f}
                overdue
                onDone={async () => {
                  try {
                    await api('/followups/' + f.id, {
                      method: 'PATCH',
                      body: JSON.stringify({
                        status: 'completed'
                      })
                    });

                    await load();
                  } catch (e: any) {
                    setError(e.message);
                  }
                }}
              />
            ))}

            <h4 className="subhead">Upcoming</h4>

            {followups
              .filter(
                f =>
                  f.status === 'pending' &&
                  new Date(f.scheduled_at) >= new Date()
              )
              .map(f => (
                <FollowupRow
                  key={f.id}
                  f={f}
                  onDone={async () => {
                    try {
                      await api('/followups/' + f.id, {
                        method: 'PATCH',
                        body: JSON.stringify({
                          status: 'completed'
                        })
                      });

                      await load();
                    } catch (e: any) {
                      setError(e.message);
                    }
                  }}
                />
              ))}

            {!followups.length && (
              <Empty
                icon={<CalendarClock />}
                title="No follow-ups yet"
                text="Schedule a callback from a client conversation."
              />
            )}

          </section>
        )}

        {/* Tasks */}
        {page === 'My Tasks' && (
          <section className="panel page-panel">

            <div className="panel-head">
              <div>
                <h3>Tasks</h3>
                <p>Personal and company work in one place.</p>
              </div>

              <button
                className="primary"
                onClick={() => setShowTask(true)}
              >
                <Plus size={16} /> Add task
              </button>
            </div>

            {tasks.map(t => (
              <TaskRow
                key={t.id}
                task={t}
                onDone={async () => {
                  try {
                    await api('/tasks/' + t.id, {
                      method: 'PATCH',
                      body: JSON.stringify({
                        status: 'completed'
                      })
                    });

                    await load();
                  } catch (e: any) {
                    setError(e.message);
                  }
                }}
              />
            ))}

            {!tasks.length && (
              <Empty
                icon={<ListTodo />}
                title="No tasks created"
                text="Add your first task and set a deadline."
              />
            )}

          </section>
        )}

        {/* Call History */}
        {page === 'Call History' && (
          <section className="panel page-panel">

            <div className="panel-head">
              <div>
                <h3>Call history</h3>
                <p>
                  Start a new call record from the clients page.
                </p>
              </div>

              <button
                className="secondary"
                onClick={() => setPage('Clients / Leads')}
              >
                Find a client
              </button>
            </div>

            <Empty
              icon={<PhoneCall />}
              title="Call records are linked to client profiles"
              text="Open Clients / Leads and select Log call to save a discussion and next follow-up."
            />

          </section>
        )}

        {/* Calendar */}
        {page === 'Calendar' && (
          <section className="panel page-panel">

            <div className="panel-head">
              <div>
                <h3>Calendar agenda</h3>
                <p>Scheduled follow-ups and deadlines.</p>
              </div>
            </div>

            {[...followups]
              .sort((a, b) =>
                (a.scheduled_at || '').localeCompare(
                  b.scheduled_at || ''
                )
              )
              .map(f => (
                <FollowupRow key={f.id} f={f} />
              ))}

            {!followups.length && (
              <Empty
                icon={<CalendarDays />}
                title="Your calendar is clear"
                text="Scheduled follow-ups will appear here."
              />
            )}

          </section>
        )}

        {/* Employees */}
        {page === 'Employees' && (
          <section className="panel page-panel">

            <div className="panel-head">
              <div>
                <h3>Employee management</h3>
                <p>
                  Manage workspace access and team accounts.
                </p>
              </div>

              {user.role === 'admin' && (
                <button
                  className="primary"
                  onClick={() => setShowEmployee(true)}
                >
                  <Plus size={16} /> Add employee
                </button>
              )}
            </div>

            {employees.map(emp => (
              <div className="follow-row" key={emp.id}>

                <div className="avatar">
                  {safeUserName(
                    emp?.name,
                    emp?.email || 'U'
                  ).slice(0, 1).toUpperCase()}
                </div>

                <div className="event-main">
                  <b>
                    {safeUserName(
                      emp?.name,
                      emp?.email || 'Employee'
                    )}
                  </b>

                  <span>{emp.email}</span>
                </div>

                <span className="pill">{emp.role}</span>

              </div>
            ))}

            {!employees.length && (
              <Empty
                icon={<Users />}
                title="No employee accounts"
                text="Create employee accounts to share client follow-ups with your team."
              />
            )}

          </section>
        )}

        {/* Reports */}
        {page === 'Reports' && (
          <div className="stats-grid">

            <Stat
              icon={<PhoneCall />}
              label="Clients"
              value={summary.clients || 0}
              tone="green"
            />

            <Stat
              icon={<CalendarClock />}
              label="Follow-ups"
              value={followups.length}
              tone="blue"
            />

            <Stat
              icon={<CheckCircle2 />}
              label="Completed tasks"
              value={summary.tasks_completed || 0}
              tone="purple"
            />

            <Stat
              icon={<AlertTriangle />}
              label="Overdue"
              value={summary.overdue || 0}
              tone="orange"
            />

          </div>
        )}

        {/* Settings */}
        {page === 'Settings' && (
          <section className="panel page-panel">

            <h3>Notification settings</h3>

            <p className="muted">
              Browser notifications are shown while this workspace
              is open. Configure email and WhatsApp credentials
              in the server .env file.
            </p>

            <button
              className="secondary"
              onClick={() => Notification.requestPermission()}
            >
              Enable browser notifications
            </button>

            <div className="settings-info">

              <b>Email</b>
              <span>SMTP settings · server configuration</span>

              <b>WhatsApp</b>
              <span>
                WhatsApp Business Cloud API · server configuration
              </span>

              <b>Timezone</b>
              <span>Asia/Kolkata recommended</span>

            </div>

          </section>
        )}

      </main>

      {/* Employee Modal */}
      {showEmployee && (
        <Modal
          title="Create employee account"
          close={() => setShowEmployee(false)}
        >
          <form
            onSubmit={e =>
              submit(e, '/users', () => setShowEmployee(false))
            }
          >
            <Field label="Employee name" name="name" required />
            <Field label="Email address" name="email" type="email" required />
            <Field label="Phone number" name="phone" />
            <Field label="Temporary password" name="password" type="password" required />

            <label>Role</label>

            <select name="role">
              <option value="employee">Employee</option>
              <option value="admin">Admin</option>
            </select>

            <button className="primary full">
              Create account
            </button>
          </form>
        </Modal>
      )}

      {/* Client Modal */}
      {showClient && (
        <Modal
          title="Add a client"
          close={() => setShowClient(false)}
        >
          <form
            onSubmit={e =>
              submit(e, '/clients', () => setShowClient(false))
            }
          >
            <Field label="Business name" name="business_name" required />
            <Field label="Contact person" name="contact_name" />
            <Field label="Phone number" name="phone" />
            <Field label="WhatsApp number" name="whatsapp_number" />
            <Field label="Email" name="email" type="email" />

            <div className="form-row">
              <Field label="Category" name="category" />
              <Field label="City" name="city" />
            </div>

            <Field
              label="Interested service"
              name="service"
              placeholder="Website development, ReviewSmart AI…"
            />

            <Field
              label="Lead source"
              name="source"
              placeholder="Google, LinkedIn, referral…"
            />

            <label>Notes</label>
            <textarea name="notes" />

            <button className="primary full">
              Save client
            </button>
          </form>
        </Modal>
      )}

      {/* Task Modal */}
      {showTask && (
        <Modal
          title="Create task"
          close={() => setShowTask(false)}
        >
          <form
            onSubmit={e =>
              submit(e, '/tasks', () => setShowTask(false))
            }
          >
            <Field label="Task title" name="title" required />

            <label>Description</label>
            <textarea name="description" />

            <Field
              label="Due date & time"
              name="due_at"
              type="datetime-local"
            />

            <label>Priority</label>

            <select name="priority">
              <option value="medium">Medium</option>
              <option value="high">High</option>
              <option value="low">Low</option>
            </select>

            <button className="primary full">
              Create task
            </button>
          </form>
        </Modal>
      )}

      {/* Follow-up Modal */}
      {showFollowup && (
        <Modal
          title="Schedule a follow-up"
          close={() => setShowFollowup(false)}
        >
          <form
            onSubmit={e =>
              submit(e, '/followups', () => setShowFollowup(false))
            }
          >
            <label>Client</label>

            <select name="client_id" required>
              {clients.map(c => (
                <option key={c.id} value={c.id}>
                  {c.business_name}
                </option>
              ))}
            </select>

            <Field
              label="Follow-up title"
              name="title"
              defaultValue="Call client again"
            />

            <Field
              label="Date & time"
              name="scheduled_at"
              type="datetime-local"
              required
            />

            <label>Notes</label>
            <textarea name="notes" />

            <button className="primary full">
              Schedule reminder
            </button>
          </form>
        </Modal>
      )}

      {/* Call Modal */}
      {showCall && (
        <Modal
          title="Log client call"
          close={() => setShowCall(false)}
        >
          <form
            onSubmit={e =>
              submit(e, '/calls', () => setShowCall(false))
            }
          >
            <input
              type="hidden"
              name="client_id"
              value={selectedClient}
            />

            <label>Call outcome</label>

            <select name="outcome">
              <option>Interested</option>
              <option>Call back</option>
              <option>Meeting scheduled</option>
              <option>Not interested</option>
              <option>No answer</option>
            </select>

            <label>Discussion notes</label>

            <textarea
              name="notes"
              placeholder="What did you discuss?"
              required
            />

            <Field
              label="Duration (minutes)"
              name="duration_minutes"
              type="number"
              defaultValue="0"
            />

            <Field
              label="Next action"
              name="next_action"
              placeholder="Send quotation / Call again"
            />

            <Field
              label="Next follow-up date & time"
              name="followup_at"
              type="datetime-local"
            />

            <button className="primary full">
              Save call & follow-up
            </button>
          </form>
        </Modal>
      )}

    </div>
  );
}

// Dashboard statistic card.
function Stat({ icon, label, value, tone }: any) {
  return (
    <div className="stat-card">
      <div className={`stat-icon ${tone}`}>
        {icon}
      </div>

      <div>
        <span>{label}</span>
        <strong>{value}</strong>
      </div>

      <ArrowUpRight className="stat-arrow" size={17} />
    </div>
  );
}

// Follow-up row.
function FollowupRow({ f, onDone, overdue }: any) {
  return (
    <div className="follow-row">

      <div className="event-icon">
        <PhoneCall size={17} />
      </div>

      <div className="event-main">
        <b>{f.client_name}</b>

        <span>
          {f.title} · {f.phone || 'No phone number'}
        </span>
      </div>

      <div className="event-time">
        <b>
          {new Date(f.scheduled_at).toLocaleDateString('en-IN', {
            day: 'numeric',
            month: 'short'
          })}
        </b>

        <span>
          {new Date(f.scheduled_at).toLocaleTimeString('en-IN', {
            hour: '2-digit',
            minute: '2-digit'
          })}
        </span>
      </div>

      {overdue && (
        <span className="pill overdue">
          Overdue
        </span>
      )}

      {onDone && (
        <button
          className="icon-btn done-btn"
          title="Mark complete"
          onClick={onDone}
        >
          <CheckCircle2 size={18} />
        </button>
      )}

    </div>
  );
}

// Task row.
function TaskRow({ task, onDone }: any) {
  return (
    <div className="task-row">

      <button
        className="check"
        onClick={onDone}
      >
        <CheckCircle2 size={19} />
      </button>

      <div className="event-main">
        <b className={
          task.status === 'completed' ? 'strike' : ''
        }>
          {task.title}
        </b>

        <span>
          {task.description || 'No description'}
        </span>
      </div>

      <span className={`pill ${task.priority}`}>
        {task.priority}
      </span>

      {task.due_at && (
        <span className="task-date">
          <Clock3 size={13} />

          {new Date(task.due_at).toLocaleDateString('en-IN', {
            day: 'numeric',
            month: 'short'
          })}
        </span>
      )}

    </div>
  );
}

// Empty state.
function Empty({ icon, title, text }: any) {
  return (
    <div className="empty">
      <div>{icon}</div>
      <b>{title}</b>
      <span>{text}</span>
    </div>
  );
}

// Reusable modal.
function Modal({ title, close, children }: any) {
  return (
    <div
      className="modal-backdrop"
      onMouseDown={e => {
        if (e.target === e.currentTarget) {
          close();
        }
      }}
    >
      <div className="modal">

        <div className="modal-head">
          <h3>{title}</h3>

          <button
            className="icon-btn"
            onClick={close}
          >
            <X />
          </button>
        </div>

        {children}

      </div>
    </div>
  );
}

// Reusable form field.
function Field({
  label,
  name,
  type = 'text',
  required = false,
  placeholder = '',
  defaultValue
}: any) {
  return (
    <>
      <label>{label}</label>

      <input
        name={name}
        type={type}
        required={required}
        placeholder={placeholder}
        defaultValue={defaultValue}
      />
    </>
  );
}

export default App;
