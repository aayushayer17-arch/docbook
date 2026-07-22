// app.js — shared utilities used across all pages
const API_BASE = '/api';

const Auth = {
  getToken(){ return localStorage.getItem('db_token'); },
  getUser(){ try{ return JSON.parse(localStorage.getItem('db_user')); }catch(e){ return null; } },
  setSession(token,user){ localStorage.setItem('db_token', token); localStorage.setItem('db_user', JSON.stringify(user)); },
  clear(){ localStorage.removeItem('db_token'); localStorage.removeItem('db_user'); },
  isLoggedIn(){ return !!this.getToken(); },
  requireRole(role){
    const u = this.getUser();
    if(!this.isLoggedIn() || !u || u.role !== role){
      window.location.href = 'login.html';
      return null;
    }
    return u;
  }
};

async function api(path, { method='GET', body=null, auth=true } = {}){
  const headers = { 'Content-Type':'application/json' };
  if(auth && Auth.getToken()) headers['Authorization'] = 'Bearer ' + Auth.getToken();
  let res;
  try {
    res = await fetch(API_BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch (fetchErr) {
    const err = new Error('Unable to connect to the server. Please check your connection and try again.');
    err.status = 0;
    throw err;
  }
  let data = {};
  try{ data = await res.json(); }catch(e){ /* no body */ }
  if(!res.ok){
    const message = res.status >= 500
      ? 'Something went wrong. Please try again.'
      : (data && data.error ? data.error : 'Something went wrong. Please try again.');
    const err = new Error(message);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function toast(message, type='success'){
  let host = document.getElementById('toast-host');
  if(!host){
    host = document.createElement('div');
    host.id = 'toast-host';
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = message;
  host.appendChild(el);
  setTimeout(()=>{ el.remove(); }, 4200);
}

function initials(name=''){
  return name.split(' ').filter(Boolean).slice(0,2).map(p=>p[0].toUpperCase()).join('');
}

function escapeHtml(str=''){
  return String(str).replace(/[&<>"']/g, (c)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function fmtDate(dateStr){
  const d = new Date(dateStr + 'T00:00:00');
  return d.toLocaleDateString(undefined, { weekday:'short', month:'short', day:'numeric', year:'numeric' });
}
function fmtTime(t){
  const [h,m] = t.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m.toString().padStart(2,'0')} ${ampm}`;
}
function todayStr(){
  return new Date().toISOString().slice(0,10);
}

function statusBadge(status){
  const map = { pending:'Pending', confirmed:'Confirmed', completed:'Completed', cancelled:'Cancelled', rejected:'Rejected' };
  return `<span class="badge badge-${status}">${map[status] || status}</span>`;
}

// Renders the shared top navigation bar; `active` is the current page key.
function renderNavbar(active){
  const user = Auth.getUser();
  const host = document.getElementById('navbar');
  if(!host) return;

  const pulse = `<svg class="pulse" viewBox="0 0 60 24" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M0 12H14L18 4L24 20L29 12H35L39 6L43 18L47 12H60" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;

  let links = '';
  if(!user){
    if(active === 'home'){
      links = `
        <a href="/find-doctors.html" class="${active==='find'?'active':''}">Find Doctors</a>
        <a href="/#services">Services</a>
        <a href="/#about">About</a>
        <a class="btn btn-primary btn-sm" href="/register.html">Sign Up Free</a>
      `;
    } else {
      links = `
        <a href="/" class="${active==='home'?'active':''}">Home</a>
        <a href="/login.html" class="${active==='login'?'active':''}">Log in</a>
        <a class="btn btn-primary btn-sm" href="/register.html">Get started</a>
      `;
    }
  } else if(user.role === 'patient'){
    links = `
      <a href="/patient-dashboard.html" class="${active==='dashboard'?'active':''}">My appointments</a>
      <a href="/recommend-doctor.html" class="${active==='recommend'?'active':''}">Get recommendation</a>
      <a href="/find-doctors.html" class="${active==='find'?'active':''}">Find a doctor</a>
      <button class="linklike" onclick="logout()">Log out</button>
    `;
  } else if(user.role === 'doctor'){
    links = `
      <a href="/doctor-dashboard.html" class="${active==='dashboard'?'active':''}">Dashboard</a>
      <a href="/doctor-availability.html" class="${active==='availability'?'active':''}">Availability</a>
      <button class="linklike" onclick="logout()">Log out</button>
    `;
  } else if(user.role === 'admin'){
    links = `
      <a href="/admin-dashboard.html" class="${active==='dashboard'?'active':''}">Overview</a>
      <a href="/admin-users.html" class="${active==='users'?'active':''}">Users</a>
      <a href="/admin-appointments.html" class="${active==='appointments'?'active':''}">Appointments</a>
      <button class="linklike" onclick="logout()">Log out</button>
    `;
  }

  const homeTarget = user ? `/${user.role}-dashboard.html` : '/';
  host.innerHTML = `
    <a href="${homeTarget}" class="brand">${pulse} DocBook</a>
    <nav class="nav-links">${links}</nav>
  `;
}

function fmtWaitMinutes(mins){
  if(mins <= 0) return 'Any moment if a slot opens';
  if(mins < 60) return `~${mins} min`;
  const h = Math.floor(mins/60), m = mins%60;
  return m ? `~${h}h ${m}m` : `~${h}h`;
}

function renderStarRating(rating, count){
  if(!rating) return '<span class="muted">No ratings yet</span>';
  const full = Math.round(Number(rating));
  return `<span class="star-rating">${'★'.repeat(full)}${'☆'.repeat(5-full)}</span> <span class="muted">${Number(rating).toFixed(1)} (${count||0})</span>`;
}

function logout(){
  Auth.clear();
  window.location.href = '/';
}

// Generic small word-of-the-day style vocabulary tip (used sparingly by some pages, optional)
