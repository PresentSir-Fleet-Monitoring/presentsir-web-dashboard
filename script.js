    let AUTH_TOKEN = localStorage.getItem('ps_token'), 
        USER_EMAIL = localStorage.getItem('ps_email'), 
        USER_PIC = localStorage.getItem('ps_pic'),
        USER_NAME = localStorage.getItem('ps_name') || "";
    
    let routes = [], busMarkers = {}, busData = {}, userCoords = null, trackingBusId = null;
    let userMarker = null, firstLaunch = true, isSharing = false, animInterval = null, dataInterval = null;
    let stompSenderClient = null, stompPublicClient = null;
    let lastShoutedUser = "", lastShoutTime = 0, lastDropTime = 0;

    const SERVER_URL = "https://presentsir-server.onrender.com/ps/ws";

    const map = L.map("map", { zoomControl: false, attributionControl: false }).setView([17.2, 74.4], 13);
    L.tileLayer("https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png").addTo(map);

    const heat = L.heatLayer([], { radius: 25, blur: 15 }).addTo(map);
    const footprintGroup = L.markerClusterGroup({ 
        iconCreateFunction: (c) => L.divIcon({ html: `<div class="cluster-small">${c.getChildCount()}</div>`, iconSize: [35, 35] }) 
    }).addTo(map);

    function speak(t) { 
        if ('speechSynthesis' in window) { 
            window.speechSynthesis.cancel(); 
            const m = new SpeechSynthesisUtterance(t); 
            m.rate = 1.1; 
            window.speechSynthesis.speak(m); 
        } 
    }

    function handleGoogleLogin(r) {
        const p = JSON.parse(atob(r.credential.split('.')[1]));
        AUTH_TOKEN = r.credential; USER_EMAIL = p.email; USER_PIC = p.picture; USER_NAME = p.name;
        localStorage.setItem('ps_token', AUTH_TOKEN); localStorage.setItem('ps_email', USER_EMAIL); 
        localStorage.setItem('ps_pic', USER_PIC); localStorage.setItem('ps_name', USER_NAME);
        initApp();
    }

    function initApp() {
        if (!AUTH_TOKEN) return;
        document.getElementById("login-overlay").style.display = "none";
        if(USER_PIC) document.getElementById("user-avatar").innerHTML = `<img src="${USER_PIC}" style="width:100%; height:100%; object-fit:cover;">`;
        initUserLocation(); 
        fetchRoutes(); 
        initPublicSocket();
    }
    if (AUTH_TOKEN) window.onload = initApp;

    function initPublicSocket() {
        const socket = new SockJS(SERVER_URL);
        stompPublicClient = Stomp.over(socket);
        stompPublicClient.debug = null;
        stompPublicClient.connect({ 'iam': 'receiver', 'email': USER_EMAIL }, () => {
            stompPublicClient.subscribe("/topic/public-users", m => {
                const data = JSON.parse(m.body);
                const lat = parseFloat(data.lat || data.latitude);
                const lng = parseFloat(data.lng || data.longitude);
                if (isNaN(lat) || isNaN(lng)) return;

                const displayName = data.name || (data.email ? data.email.split('@')[0] : "Someone");
                const cleanName = displayName.replace(/[0-9]/g, '').trim(); 
                const now = Date.now();
                
                if (data.email !== USER_EMAIL && (lastShoutedUser !== cleanName || now - lastShoutTime > 15000)) {
                    speak(`${cleanName} dropped a trail.`);
                    lastShoutedUser = cleanName; lastShoutTime = now;
                }
                renderFootprint(data, displayName);
            });
        });
    }

    function dropFootprint() {
        if (!userCoords || isNaN(userCoords[0])) return speak("Waiting for GPS");
        const now = Date.now();
        if (now - lastDropTime < 30000) {
            speak(`Wait ${Math.ceil((30000 - (now - lastDropTime)) / 1000)} seconds`);
            return;
        }
        stompPublicClient.send("/app/public-location", {}, JSON.stringify({ 
            name: USER_NAME, email: USER_EMAIL, lat: userCoords[0], lng: userCoords[1] 
        }));
        lastDropTime = now;
        speak("Trail dropped");
    }

    function renderFootprint(d, name) {
        const lat = parseFloat(d.lat || d.latitude);
        const lng = parseFloat(d.lng || d.longitude);
        heat.addLatLng([lat, lng, 0.5]);
        const html = `<div class="fp-animated-container"><div class="fp-avatar" style="background-image:url('${d.pic || "https://ui-avatars.com/api/?name="+name}')"></div><div class="user-label-fp">${name}</div></div>`;
        const m = L.marker([lat, lng], { icon: L.divIcon({ html: html, iconSize: [40, 60] }) });
        footprintGroup.addLayer(m);
        setTimeout(() => footprintGroup.removeLayer(m), 300000); 
    }

    async function fetchRoutes() {
        const list = document.getElementById("routesList");
        list.innerHTML = Array(3).fill('<div class="loading-skeleton"><div class="sk-icon"></div><div class="sk-text"></div></div>').join('');
        try {
            const res = await fetch("https://presentsir-server.onrender.com/ps/api/public/buses");
            routes = await res.json();
            renderRoutes(); 
            initLiveTracking();
        } catch (e) { console.error("Fetch failed", e); }
    }

function initLiveTracking() {
    console.log("%c 🛰️ Initializing Live Tracking Listener... ", 'background: #0f172a; color: #fff');
    
    const socket = new SockJS(SERVER_URL);
    const client = Stomp.over(socket);
    client.debug = null; 

    client.connect({ iam: "receiver", email: USER_EMAIL }, () => {
        console.log("%c ✅ Tracking Listener Connected ", 'color: #22c55e; font-weight: bold');
        
        routes.forEach(r => {
            const topic = `/topic/bus-location/${r.busId}`;
            
            client.subscribe(topic, msg => {
                try {
                    const data = JSON.parse(msg.body);
                    
                    // LOG INCOMING DATA
                    console.log(`%c 📥 Incoming [Bus ${r.busId}]:`, 'color: #3b82f6; font-weight: bold', {
                        route: r.routeName,
                        lat: data.lat || data.latitude,
                        lng: data.lng || data.longitude,
                        speed: data.speed
                    });

                    const lat = parseFloat(data.lat || data.latitude);
                    const lng = parseFloat(data.lng || data.longitude);

                    if (!isNaN(lat) && !isNaN(lng)) {
                        busData[r.busId] = { 
                            pos: [lat, lng], 
                            speed: Math.round(data.speed || 0), 
                            lastSeen: Date.now() 
                        };
                        updateMarker(r.busId, r.routeName); 
                        renderRoutes(document.getElementById('search').value);
                    } else {
                        console.warn(`⚠️ Received invalid coordinates for Bus ${r.busId}:`, data);
                    }
                } catch (e) {
                    console.error(`❌ Error parsing message for Bus ${r.busId}:`, e);
                }
            });
        });
    }, (err) => {
        console.error("❌ Tracking Listener Connection Failed. Retrying in 5s...", err);
        setTimeout(initLiveTracking, 5000);
    });

    setInterval(checkOfflineBuses, 10000);
}

    function updateMarker(id, name) {
        const bus = busData[id];
        if (!bus || !bus.pos || isNaN(bus.pos[0])) return;

        if (!busMarkers[id]) {
            busMarkers[id] = L.marker(bus.pos, { 
                icon: L.divIcon({ html: `<div class="bus-radar-marker"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="4" y="6" width="16" height="12" rx="2"/><path d="M4 14h16M8 18v2M16 18v2"/></svg></div>`, iconSize: [44, 44] }) 
            }).addTo(map).bindTooltip(name, { permanent: true, direction: 'top', offset: [0, -25] });
        } else {
            busMarkers[id].setLatLng(bus.pos);
        }
        
        if (id === trackingBusId) { 
            document.getElementById('speed-val').innerText = bus.speed || 0; 
            map.panTo(bus.pos); 
        }
    }

    function checkOfflineBuses() {
        const now = Date.now();
        for (const id in busData) { 
            if (now - busData[id].lastSeen > 35000 && busMarkers[id]) { 
                map.removeLayer(busMarkers[id]); delete busMarkers[id]; 
            } 
        }
    }

    function renderRoutes(filter = "") {
        const list = document.getElementById("routesList");
        const navTitle = document.getElementById("nav-title");
        if (!routes || routes.length === 0) return;
        const now = Date.now();
        const sorted = [...routes].filter(r => r.routeName.toLowerCase().includes(filter.toLowerCase()))
            .sort((a, b) => (busData[b.busId] && now - busData[b.busId].lastSeen < 35000) - (busData[a.busId] && now - busData[a.busId].lastSeen < 35000));

        list.innerHTML = "";
        sorted.forEach(r => {
            const bus = busData[r.busId];
            const isLive = bus && (now - bus.lastSeen < 35000);
            const isSelected = r.busId === trackingBusId;
            if (isSelected) { navTitle.innerText = r.routeName; navTitle.style.color = "var(--primary)"; }
            
            let statusText = isLive ? 'ACTIVE NOW' : 'OFFLINE';
            if (!isLive && bus) statusText = `LAST SEEN ${Math.floor((now - bus.lastSeen) / 60000)}m AGO`;
            
            const div = document.createElement("div");
            div.className = `route-card ${isSelected ? 'selected' : ''} ${isLive ? 'is-online' : 'offline'}`;
            div.innerHTML = `<div class="card-bus-icon"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="${isLive ? 'white' : '#94a3b8'}" stroke-width="2.5"><rect x="4" y="6" width="16" height="12" rx="2"/><path d="M4 14h16M8 18v2M16 18v2"/></svg><div class="status-ping"></div></div>
                <div style="flex:1; margin-left:15px"><div style="display:flex; justify-content:space-between; align-items:center"><b style="font-size:16px">${r.routeName}</b><span style="color:var(--primary); font-weight:900">${(isLive && userCoords) ? (map.distance(userCoords, bus.pos)/1000).toFixed(1)+' km' : '--'}</span></div>
                <div style="font-size:11px; font-weight:700; color:${isLive ? '#22c55e' : '#64748b'}">${statusText}</div></div>`;
            div.onclick = () => { trackingBusId = r.busId; if(isLive) map.flyTo(bus.pos, 17); toggleSheet(false); renderRoutes(filter); };
            list.appendChild(div);
        });
    }

    function initUserLocation() {
        if (navigator.geolocation) {
            navigator.geolocation.watchPosition(pos => {
                userCoords = [pos.coords.latitude, pos.coords.longitude];
                if (firstLaunch) { map.flyTo(userCoords, 16); firstLaunch = false; }
                if (!userMarker) {
                    userMarker = L.marker(userCoords, { icon: L.divIcon({ html: '<div style="width:14px; height:14px; background:var(--primary); border:3px solid white; border-radius:50%; box-shadow:0 0 20px rgba(37, 99, 235, 0.5);"></div>' }) }).addTo(map);
                } else userMarker.setLatLng(userCoords);
            }, null, { enableHighAccuracy: true });
        }
    }

    function centerMap() { if (userCoords && !isNaN(userCoords[0])) map.flyTo(userCoords, 16); else speak("GPS searching"); }

async function sendLocationToggle() {
    if (!userCoords || isNaN(userCoords[0])) {
        console.error("Location Share Attempted: GPS coordinates are null or invalid.");
        return speak("GPS not ready");
    }
    
    if (!trackingBusId) { 
        console.warn("Location Share Attempted: No busId selected.");
        speak("Select a route"); 
        return toggleSheet(true); 
    }
    
    const btn = document.getElementById('shareBtn');
    
    if (!isSharing) {
        isSharing = true; 
        btn.classList.add('sharing'); 
        speak("Sharing live");
        
        console.log(`%c Initializing Socket for Bus: ${trackingBusId} `, 'background: #2563eb; color: #fff');

        // Animation logic
        animInterval = setInterval(() => {
            const h = document.createElement('div'); h.className = 'floating-heart'; h.innerHTML = '❤️';
            h.style.right = (30 + (Math.random()-0.5)*40)+'px'; document.body.appendChild(h);
            setTimeout(() => h.remove(), 2500);
        }, 600);

        const socket = new SockJS(SERVER_URL);
        stompSenderClient = Stomp.over(socket);
        stompSenderClient.debug = null; // Set to console.log for full STOMP frame debugging

        const connectHeaders = { 
            email: USER_EMAIL, 
            busId: trackingBusId.toString(), 
            iam: 'sender' 
        };

        stompSenderClient.connect(connectHeaders, () => {
            console.log("%c Socket Connected! Starting data transmission... ", 'color: #22c55e; font-weight: bold');
            
           dataInterval = setInterval(() => { 
    if (userCoords && stompSenderClient.connected) { 
        const payload = { 
            userEmail: USER_EMAIL, 
            busId: parseInt(trackingBusId), 
            // Send both common naming conventions
            lat: userCoords[0], 
            lng: userCoords[1],
            latitude: userCoords[0], 
            longitude: userCoords[1] 
        };

        console.log("📤 Sending Location Update:", payload);
        stompSenderClient.send("/app/bus-location", {}, JSON.stringify(payload)); 
    } 
}, 5000);
        }, (error) => {
            console.error("STOMP Connection Error:", error);
            stopSharing();
        });
    } else {
        console.log("Stopping location share manually.");
        stopSharing();
    }
}

    function stopSharing() {
        isSharing = false; document.getElementById('shareBtn').classList.remove('sharing');
        speak("Sharing stopped"); clearInterval(animInterval); clearInterval(dataInterval); 
        if(stompSenderClient) stompSenderClient.disconnect();
    }

    function toggleSheet(open) { document.getElementById("sheet").classList.toggle("open", open); }
    function signOut() { localStorage.clear(); location.reload(); }
    let wakeLock = null;

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
      console.log('🔓 Wake Lock Active: Screen will not sleep');
    }
  } catch (err) {
    console.error(`${err.name}, ${err.message}`);
  }
}