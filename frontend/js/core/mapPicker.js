/**
 * 지도에서 장소 선택(사업장·거래처 공용): 지도를 눌러 위치를 정하고 반경을 슬라이더로 조절한다.
 * - 지도: Leaflet(frontend/vendor/leaflet, 공식 해시 확인본) + OpenStreetMap 타일. 주소 검색은 서버(/geo/search)가 대신 호출한다(카카오 키가 있으면 카카오, 없으면 OpenStreetMap + 한국 주소 보정).
 *   검색하면 첫 결과로 바로 이동해 좌표를 보여 주고, 정확도(건물·도로·동 단위)를 표시한다.
 * - 지도를 불러오지 못해도(오프라인 등) 위도·경도·반경을 직접 입력해 저장할 수 있다.
 * - 반환: 적용하면 {name, lat, lng, r, addr}, 취소하면 null.
 * 구현 시점: Phase 2
 */
import { get } from './api.js';
import { esc } from './util.js';

const BASE = new URL('../../vendor/leaflet/', import.meta.url).href;
let loading = null;

export function loadLeaflet() {
  if (globalThis.L) return Promise.resolve(globalThis.L);
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = BASE + 'leaflet.css';
    document.head.appendChild(css);
    const js = document.createElement('script');
    js.src = BASE + 'leaflet.js';
    js.onload = () => resolve(globalThis.L);
    js.onerror = () => { loading = null; reject(new Error('지도 라이브러리를 불러오지 못했습니다.')); };
    document.head.appendChild(js);
  });
  return loading;
}

export const OSM = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const ATTR = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
const SEOUL = [37.5665, 126.9780];

export async function pickPlace(opt) {
  const o = { name: '', lat: null, lng: null, r: 300, addr: '', others: [], minR: 30, maxR: 2000, nameLabel: '이름', color: '#1f6f5c', ...opt };
  const prevFocus = document.activeElement;
  const back = document.createElement('div');
  back.className = 'mp-back';
  back.innerHTML = `<div class="mp" role="dialog" aria-modal="true" aria-label="${esc(o.title)}">
    <div class="mp-head"><b>${esc(o.title)}</b><button class="btn" data-mp="cancel" aria-label="닫기">닫기</button></div>
    <div class="mp-body">
      <div class="mp-side">
        <div><label class="lbl" for="mp-name">${esc(o.nameLabel)}</label><input id="mp-name" class="fld" value="${esc(o.name)}" autocomplete="off"></div>
        <div><label class="lbl" for="mp-q">주소·장소 검색</label><div class="row" style="flex-wrap:nowrap"><input id="mp-q" class="fld" placeholder="예: 판교역, 서울 영등포구 당산동" autocomplete="off"><button class="btn" data-mp="search">검색</button></div>
          <div id="mp-results" class="mp-results" role="listbox" aria-label="검색 결과"></div></div>
        <div><label class="lbl" for="mp-addr">주소(표시용)</label><input id="mp-addr" class="fld" value="${esc(o.addr)}" autocomplete="off"></div>
        <div class="grid2" style="grid-template-columns:1fr 1fr"><div><label class="lbl" for="mp-lat">위도</label><input id="mp-lat" class="fld" type="number" step="any"></div>
          <div><label class="lbl" for="mp-lng">경도</label><input id="mp-lng" class="fld" type="number" step="any"></div></div>
        <div><label class="lbl" for="mp-r">반경 <b id="mp-rv" class="tabular"></b> m</label>
          <div class="row" style="flex-wrap:nowrap"><input id="mp-r" type="range" min="${o.minR}" max="${o.maxR}" step="10" style="flex:1"><input id="mp-rn" class="fld" type="number" min="${o.minR}" max="${o.maxR}" style="width:5.5rem" aria-label="반경 직접 입력"></div></div>
        <div class="row"><button class="btn" data-mp="gps">내 위치로</button></div>
        <div class="small muted">지도를 누르거나 핀을 끌어 위치를 정하세요. 원이 허용 반경입니다. 회색·보라색 원은 이미 등록된 사업장·거래처입니다.</div>
      </div>
      <div class="mp-mapwrap"><div id="mp-map" class="mp-map"></div><div id="mp-note" class="small muted mp-note"></div></div>
    </div>
    <div class="mp-foot"><span id="mp-err" class="bad-t small grow" role="alert"></span><button class="btn" data-mp="cancel">취소</button><button class="btn btn-p" data-mp="ok">적용</button></div></div>`;
  document.body.appendChild(back);

  const $ = id => back.querySelector('#' + id);
  const st = { lat: o.lat, lng: o.lng, r: o.r, addrTouched: !!o.addr };
  let map = null, marker = null, circle = null, L = null, geoTimer = null;

  const setR = r => { st.r = Math.max(o.minR, Math.min(o.maxR, Math.round(+r) || o.minR)); $('mp-r').value = st.r; $('mp-rn').value = st.r; $('mp-rv').textContent = st.r; circle?.setRadius(st.r); };
  const setPos = (lat, lng, { pan = true, reverse = false } = {}) => {
    st.lat = +(+lat).toFixed(6); st.lng = +(+lng).toFixed(6);
    $('mp-lat').value = st.lat; $('mp-lng').value = st.lng;
    if (map) {
      if (!marker) { marker = L.marker([st.lat, st.lng], { draggable: true, icon: L.divIcon({ className: '', html: '<div class="mp-pin"></div>', iconSize: [22, 22], iconAnchor: [11, 22] }) }).addTo(map); marker.on('dragend', () => { const p = marker.getLatLng(); setPos(p.lat, p.lng, { pan: false, reverse: true }); }); }
      marker.setLatLng([st.lat, st.lng]);
      if (!circle) circle = L.circle([st.lat, st.lng], { radius: st.r, color: o.color, weight: 2, fillOpacity: .15 }).addTo(map);
      circle.setLatLng([st.lat, st.lng]);
      if (pan) map.panTo([st.lat, st.lng]);
    }
    if (reverse) reverseGeocode();
  };
  function reverseGeocode() {   // 지도를 눌렀을 때만 주소를 채워 준다(직접 쓴 주소는 덮어쓰지 않음)
    clearTimeout(geoTimer);
    geoTimer = setTimeout(async () => {
      if (st.addrTouched) return;
      try {
        const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${st.lat}&lon=${st.lng}&accept-language=ko`);
        const j = await r.json();
        if (j.display_name && !st.addrTouched) $('mp-addr').value = j.display_name.split(',').slice(0, 5).join(',').trim();
      } catch { /* 주소 자동 입력 실패는 무시 */ }
    }, 500);
  }

  setR(o.r);
  if (o.lat != null) { $('mp-lat').value = o.lat; $('mp-lng').value = o.lng; }
  try {
    L = await loadLeaflet();
    map = L.map($('mp-map'), { zoomControl: true }).setView(o.lat != null ? [o.lat, o.lng] : SEOUL, o.lat != null ? 16 : 11);
    L.tileLayer(OSM, { maxZoom: 19, attribution: ATTR }).addTo(map);
    for (const x of o.others) L.circle([x.lat, x.lng], { radius: x.r, color: x.color || '#718096', weight: 1, fillOpacity: .08 }).bindTooltip(esc(x.name)).addTo(map);
    map.on('click', e => setPos(e.latlng.lat, e.latlng.lng, { pan: false, reverse: true }));
    if (o.lat != null) setPos(o.lat, o.lng, { pan: false });
    setTimeout(() => map.invalidateSize(), 50);
  } catch (e) {
    $('mp-note').textContent = '지도를 불러오지 못했습니다. 위도·경도를 직접 입력해도 저장할 수 있습니다.';
  }

  return new Promise(resolve => {
    const close = val => {
      clearTimeout(geoTimer);
      try { map?.remove(); } catch { /* 이미 제거됨 */ }
      back.remove(); document.removeEventListener('keydown', onKey, true);
      prevFocus?.focus?.();
      resolve(val);
    };
    const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } };
    document.addEventListener('keydown', onKey, true);

    back.addEventListener('input', e => {
      const id = e.target.id;
      if (id === 'mp-r' || id === 'mp-rn') setR(e.target.value);
      else if (id === 'mp-addr') st.addrTouched = true;
      else if (id === 'mp-lat' || id === 'mp-lng') {
        const la = parseFloat($('mp-lat').value), ln = parseFloat($('mp-lng').value);
        if (Number.isFinite(la) && Number.isFinite(ln) && Math.abs(la) <= 90 && Math.abs(ln) <= 180) setPos(la, ln);
      }
    });
    back.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'mp-q') { e.preventDefault(); back.querySelector('[data-mp="search"]').click(); } });
    back.addEventListener('click', async e => {
      const b = e.target.closest('[data-mp],[data-res]');
      if (e.target === back) return;       // 바깥 클릭으로는 닫지 않음(입력 손실 방지)
      if (!b) return;
      if (b.dataset.res != null) { pick(+b.dataset.res); return; }
      const act = b.dataset.mp;
      if (act === 'cancel') close(null);
      else if (act === 'search') {
        const q = $('mp-q').value.trim();
        if (!q) return;
        $('mp-results').innerHTML = '<div class="small muted">검색 중…</div>';
        try {
          const r = await get('/geo/search?q=' + encodeURIComponent(q));
          results = r.results || [];
          if (r.error) { $('mp-results').innerHTML = `<div class="small bad-t">${esc(r.error)}</div>`; return; }
          if (!results.length) { $('mp-results').innerHTML = '<div class="small muted">검색 결과가 없습니다. 도로명 주소(예: 당산로 214)나 건물·역 이름으로 검색하거나, 지도를 직접 눌러 정하세요.</div>'; return; }
          pick(0, r.provider);
        } catch (err) { $('mp-results').innerHTML = `<div class="small bad-t">검색에 실패했습니다(${esc(err.message)}). 지도를 직접 눌러 선택하세요.</div>`; }
      } else if (act === 'gps') {
        if (!navigator.geolocation) { $('mp-err').textContent = '이 브라우저는 위치 기능을 지원하지 않습니다.'; return; }
        navigator.geolocation.getCurrentPosition(p => { setPos(p.coords.latitude, p.coords.longitude, { reverse: true }); if (map) map.setView([p.coords.latitude, p.coords.longitude], 17); },
          () => { $('mp-err').textContent = '현재 위치를 가져오지 못했습니다(권한 확인).'; }, { enableHighAccuracy: true, timeout: 8000 });
      } else if (act === 'ok') {
        const name = $('mp-name').value.trim();
        if (!name) { $('mp-err').textContent = `${o.nameLabel}을(를) 입력하세요.`; $('mp-name').focus(); return; }
        if (st.lat == null || st.lng == null) { $('mp-err').textContent = '지도에서 위치를 선택하거나 좌표를 입력하세요.'; return; }
        close({ name, lat: st.lat, lng: st.lng, r: st.r, addr: $('mp-addr').value.trim() });
      }
    });
    let results = [], provider = null;
    const PREC = { exact: ['건물·지점', 'ok'], road: ['도로까지', 'warn'], area: ['동·지역까지', 'bad'] };
    /** 결과 i 로 이동: 핀·좌표·주소를 채우고, 목록에 선택 표시와 정확도 안내를 보여 준다. */
    function pick(i, prov) {
      if (prov) provider = prov;
      const r = results[i];
      setPos(r.lat, r.lng); if (map) map.setView([r.lat, r.lng], r.precision === 'area' ? 15 : 17);
      if (!st.addrTouched || !$('mp-addr').value) { $('mp-addr').value = r.addr; st.addrTouched = true; }
      if (!$('mp-name').value.trim()) $('mp-name').value = r.name || '';
      const warn = r.precision === 'exact' ? '' : `<div class="small bad-t mb">정확한 건물 위치가 아니라 ${r.precision === 'road' ? '도로' : '동·지역'} 위치입니다. 지도에서 핀을 실제 위치로 옮겨 주세요.</div>`;
      $('mp-results').innerHTML = `<div class="small mb">좌표 <b class="tabular">${r.lat.toFixed(6)}, ${r.lng.toFixed(6)}</b> <span class="chip ${PREC[r.precision][1]}">${PREC[r.precision][0]}</span>${provider === 'osm' ? ' <span class="muted">· OpenStreetMap</span>' : provider === 'kakao' ? ' <span class="muted">· 카카오</span>' : ''}</div>${warn}`
        + results.map((x, k) => `<button class="mp-res ${k === i ? 'on' : ''}" role="option" aria-selected="${k === i}" data-res="${k}"><b>${esc(x.name || '')}</b> <span class="muted">${esc(x.addr || '')}</span> <span class="chip ${PREC[x.precision][1]}">${PREC[x.precision][0]}</span></button>`).join('');
    }
    $('mp-name').focus();
  });
}
