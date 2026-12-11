'use strict';
'require baseclass';
'require fs';
'require rpc';
'require ui';

var CSS_ID = 'zont-stylesheet-v40';
var CSS_HREF = L.resource('zte-pon/zte-pon.css') + '?v=40';
var SNAP_STORAGE_KEY = 'zte_pon_v4_snap';

var callPonTick = rpc.declare({
	object: 'zte.pon',
	method: 'tick',
	params: [ 'gen' ],
	expect: { '': {} }
});

var callPonSnapshot = rpc.declare({
	object: 'zte.pon',
	method: 'snapshot',
	expect: { '': {} }
});

var callNetReload = rpc.declare({
	object: 'network',
	method: 'reload',
	expect: { '': {} }
});

function ensureCss() {
	if (typeof document === 'undefined' || document.getElementById(CSS_ID))
		return;
	var link = document.createElement('link');
	link.id = CSS_ID;
	link.rel = 'stylesheet';
	link.href = CSS_HREF;
	document.head.appendChild(link);
}

function parseJsonSafe(raw, fallback) {
	if (raw && typeof raw === 'object')
		return raw;
	if (typeof raw !== 'string')
		return fallback;
	var text = raw.trim();
	if (!text)
		return fallback;
	try {
		return JSON.parse(text);
	} catch (e) {
		return fallback;
	}
}

function loadCachedSnapshot() {
	try {
		if (typeof sessionStorage === 'undefined')
			return null;
		return parseJsonSafe(sessionStorage.getItem(SNAP_STORAGE_KEY), null);
	} catch (e) {
		return null;
	}
}

function saveCachedSnapshot(data) {
	try {
		if (typeof sessionStorage === 'undefined' || !data)
			return;
		sessionStorage.setItem(SNAP_STORAGE_KEY, JSON.stringify(data));
	} catch (e) {}
}

function execMgr(cmd) {
	return fs.exec('/usr/sbin/zte-pon-mgr', [cmd]).then(function(res) {
		var code = (res && typeof res.code === 'number') ? res.code : 0;
		var stdout = (res && typeof res.stdout === 'string') ? res.stdout : '';
		var stderr = (res && typeof res.stderr === 'string') ? res.stderr.trim() : '';

		if (code !== 0) {
			var msg = stderr || stdout.trim() || ('zte-pon-mgr ' + cmd + ' exited with code ' + code);
			throw new Error(msg);
		}
		return stdout;
	});
}

function execMgrJson(cmd, fallback) {
	var hasFallback = arguments.length >= 2;
	return execMgr(cmd).then(function(out) {
		var parsed = parseJsonSafe(out, null);
		if (parsed === null) {
			if (hasFallback)
				return fallback;
			throw new Error(_('Invalid JSON response from zte-pon-mgr %s').format(cmd));
		}
		return parsed;
	}).catch(function(err) {
		if (hasFallback)
			return fallback;
		throw err;
	});
}

function execNpuStatus() {
	return L.resolveDefault(fs.exec_direct('/usr/sbin/zte-npu-status', ['status'], 'json'), null)
		.then(function(res) { return parseJsonSafe(res, null); })
		.catch(function() { return null; });
}

function mergeTelemetryState(prev, incoming) {
	var base = prev ? Object.assign({}, prev) : {};
	if (!incoming || typeof incoming !== 'object')
		return base;

	base.engine = incoming.engine || base.engine || 'legacy';
	base.rpc_us = incoming.rpc_us !== undefined ? incoming.rpc_us : base.rpc_us;
	base.static_gen = incoming.static_gen || base.static_gen || 0;
	base.seq = incoming.seq || base.seq || 0;
	base.sample_interval_ms = incoming.sample_interval_ms || base.sample_interval_ms || 2000;

	base.driver = Object.assign({}, base.driver || {}, incoming.driver || {});
	base.pond = Object.assign({}, base.pond || {}, incoming.pond || {});
	base.optical = Object.assign({}, base.optical || {}, incoming.optical || {});
	if (incoming.npu)
		base.npu = incoming.npu;
	if (incoming.fttr)
		base.fttr = incoming.fttr;
	if (incoming.factory)
		base.factory = incoming.factory;
	if (incoming.netdevs)
		base.netdevs = incoming.netdevs;
	if (incoming.datapath)
		base.datapath = incoming.datapath;
	if (incoming.l2br)
		base.l2br = incoming.l2br;

	var hist = Array.isArray(base.rx_history_dbm) ? base.rx_history_dbm.slice() : [];
	if (incoming.optical && Array.isArray(incoming.optical.rx_history_dbm) &&
	    incoming.optical.rx_history_dbm.length) {
		hist = incoming.optical.rx_history_dbm.slice(-60);
	} else if (base.optical && isFinite(Number(base.optical.rx_power_dbm)) &&
		   base.optical.rx_power_dbm !== null) {
		hist.push(Number(base.optical.rx_power_dbm));
		if (hist.length > 60)
			hist = hist.slice(-60);
	}
	base.rx_history_dbm = hist;
	return base;
}

function pollTelemetry(prevState, forceFull) {
	var gen = (!forceFull && prevState && prevState.static_gen) ? Number(prevState.static_gen) : 0;
	var rpcPromise = forceFull ? callPonSnapshot() : callPonTick(gen);

	return rpcPromise.then(function(res) {
		if (!res || res.ok !== true)
			throw new Error((res && res.error) || 'shm_unavailable');
		var merged = mergeTelemetryState(prevState, res);
		saveCachedSnapshot(merged);
		return merged;
	}).catch(function() {
		/* Seamless fallback when rpcd plugin or zte-pond shm is warming up */
		return Promise.all([
			execMgrJson('status-json', {}),
			execNpuStatus(),
			L.resolveDefault(fs.read_direct('/var/run/zte-pon-calib.state', 'text'), '')
		]).then(function(arr) {
			var st = arr[0] || {};
			var npu = arr[1] || null;
			var fb = parseCalibA260(arr[2] || '') || {};
			var opt = Object.assign({}, fb, st.optical || {});
			if (opt.rx_power_dbm == null && fb.rx_power_dbm != null)
				opt.rx_power_dbm = fb.rx_power_dbm;
			if (opt.tx_power_dbm == null && fb.tx_power_dbm != null)
				opt.tx_power_dbm = fb.tx_power_dbm;

			var compat = {
				ok: true,
				engine: 'compat-cli',
				driver: st.driver || {},
				pond: st.pond || {},
				optical: opt,
				factory: st.factory || {},
				netdevs: st.netdevs || {},
				datapath: st.datapath || {},
				fttr: st.fttr || null,
				npu: npu
			};
			var merged = mergeTelemetryState(prevState, compat);
			saveCachedSnapshot(merged);
			return merged;
		});
	});
}

function reloadNetworkIncremental() {
	return callNetReload().catch(function() {
		return fs.exec('/etc/init.d/network', ['reload']).catch(function() {});
	});
}

function downloadTmpFile(tmpPath, filename) {
	return fs.read_direct(tmpPath, 'blob').then(function(blob) {
		var url = window.URL.createObjectURL(blob);
		var a = document.createElement('a');
		a.style.display = 'none';
		a.href = url;
		a.download = filename;
		document.body.appendChild(a);
		a.click();
		window.setTimeout(function() {
			document.body.removeChild(a);
			window.URL.revokeObjectURL(url);
		}, 1500);
		return fs.remove(tmpPath).catch(function() {});
	});
}

function notify(type, message) {
	ui.addNotification(null, E('p', {}, message), type || 'info');
}

function flagOn(v) {
	return v === true || v === 1 || v === '1' || v === 'true';
}

function fmtBytes(n) {
	var num = Number(n);
	if (!isFinite(num) || num < 0)
		return '0 B';
	var units = ['B', 'KB', 'MB', 'GB', 'TB'];
	var idx = 0;
	while (num >= 1024 && idx < units.length - 1) {
		num /= 1024;
		idx++;
	}
	return (idx === 0 ? num.toFixed(0) : num.toFixed(2)) + ' ' + units[idx];
}

function fmtBps(bps) {
	var num = Number(bps);
	if (!isFinite(num) || num <= 0)
		return '0 bps';
	if (num >= 1e9)
		return (num / 1e9).toFixed(2) + ' Gbps';
	if (num >= 1e6)
		return (num / 1e6).toFixed(1) + ' Mbps';
	if (num >= 1e3)
		return (num / 1e3).toFixed(0) + ' Kbps';
	return Math.round(num) + ' bps';
}

function fmtNum(n) {
	var num = Number(n);
	if (!isFinite(num))
		return '-';
	return num.toLocaleString();
}

function fmtUptime(sec) {
	var s = Math.floor(Number(sec) || 0);
	if (s <= 0)
		return '-';
	var d = Math.floor(s / 86400);
	var h = Math.floor((s % 86400) / 3600);
	var m = Math.floor((s % 3600) / 60);
	if (d > 0)
		return d + '天 ' + h + '小时 ' + m + '分';
	if (h > 0)
		return h + '小时 ' + m + '分';
	return m + '分钟';
}

function modeLabel(mode) {
	var key = mode ? String(mode).toLowerCase() : '';
	var map = {
		xgpon: 'XG-PON (10G / 2.5G)',
		gpon: 'GPON (2.5G / 1.25G)',
		xgspon: 'XGS-PON (10G 对称)',
		epon: '1G-EPON (1.25G)',
		'10gepon': '10G-EPON (10G / 1G)',
		'10gepon_asym': '10G-EPON (10G / 1G)',
		'10gepon_sym': '10G-EPON (10G 对称)'
	};
	return map[key] || (mode ? String(mode).toUpperCase() : '-');
}

function oltVendorLabel(vendorId) {
	var v = String(vendorId || '').trim().toUpperCase();
	if (!v)
		return '等待局端响应';
	var map = {
		HWTC: '华为 (HWTC)',
		ZTEG: '中兴 (ZTEG)',
		FHTT: '烽火 (FHTT)',
		ALCL: '诺基亚贝尔 (ALCL)',
		BDCM: '博通 (BDCM)'
	};
	return map[v] || (v + ' OLT');
}

function humanState(drv, pond) {
	if (!drv || !drv.present) {
		return {
			tone: 'err',
			title: '光猫驱动未就绪',
			subtitle: '未检测到 /dev/zte-pon，请检查配置或重载驱动'
		};
	}
	if (flagOn(drv.rx_los)) {
		return {
			tone: 'err',
			title: '无光信号 (LOS)',
			subtitle: '请检查入户光纤插头是否到位或尾纤弯曲半径'
		};
	}
	if (!flagOn(drv.tx_enabled)) {
		return {
			tone: 'warn',
			title: '激光器已关闭',
			subtitle: '光口处于停用状态，可在配置页启用或触发重新注册'
		};
	}
	var s = String(drv.onu_state || '');
	var ready = flagOn(drv.service_ready) || (pond && pond.backend_state === 'ready');
	if (/^O5\b/i.test(s) || /EPON_LINK_UP|REGISTERED|OPERATION/i.test(s)) {
		if (ready) {
			return {
				tone: 'ok',
				title: 'O5 正常在线',
				subtitle: '已完成局端注册并下发业务通道'
			};
		}
		return {
			tone: 'info',
			title: 'O5 物理就绪 · 等待业务下发',
			subtitle: '测距成功，等待局端 OLT 下发 OMCI 通道与 VLAN'
		};
	}
	if (/^O[2346]\b/i.test(s) || /WAIT_LINK|RANGING|STANDBY|SERIAL|DISCOVERY/i.test(s)) {
		return {
			tone: 'warn',
			title: '正在测距注册 (' + s + ')',
			subtitle: '正在与局端 OLT 进行物理测距与身份握手'
		};
	}
	if (/^O7\b/i.test(s)) {
		return {
			tone: 'err',
			title: 'O7 局端静默拒绝',
			subtitle: '局端拒绝了当前 SN / LOID，请核对认证参数'
		};
	}
	return {
		tone: 'warn',
		title: '等待连接 (' + (s || '未启动') + ')',
		subtitle: '光口尚未进入 O5 在线状态'
	};
}

function mwToDbm(mw) {
	if (!isFinite(mw) || mw <= 0)
		return null;
	return 10 * (Math.log(mw) / Math.LN10);
}

function parseCalibA260(rawText) {
	if (typeof rawText !== 'string' || !rawText)
		return null;
	var m = rawText.match(/^calib_a2_60=(.+)$/m);
	if (!m)
		return null;
	var parts = m[1].trim().split(/\s+/).map(function(tok) {
		return parseInt(tok, 16);
	}).filter(function(v) { return isFinite(v); });
	if (parts.length < 10 || parts.every(function(b) { return b === 0; }))
		return null;
	var tempRaw = (parts[0] << 8) | parts[1];
	if (tempRaw >= 0x8000)
		tempRaw -= 0x10000;
	return {
		temp_c: tempRaw / 256.0,
		vcc_v: ((parts[2] << 8) | parts[3]) * 0.0001,
		tx_bias_ma: ((parts[4] << 8) | parts[5]) * 0.002,
		tx_power_dbm: mwToDbm(((parts[6] << 8) | parts[7]) * 0.0001),
		rx_power_dbm: mwToDbm(((parts[8] << 8) | parts[9]) * 0.0001)
	};
}

function rxScalePct(dbm) {
	var n = Number(dbm);
	if (!isFinite(n))
		return 0;
	var pct = ((n - (-32)) / ((-5) - (-32))) * 100;
	if (pct < 1) pct = 1;
	if (pct > 99) pct = 99;
	return pct;
}

function ddmSpec(kind) {
	var specs = {
		rx: { title: '接收光功率 (RX)', unit: 'dBm', digits: 2, safeMin: -27, safeMax: -8, warnMin: -30, warnMax: -6, scaleMin: -32, scaleMax: -5, rangeText: '-27.0 ~ -8.0 dBm (ITU-T G.987.2)' },
		tx: { title: '发射光功率 (TX)', unit: 'dBm', digits: 2, safeMin: 0.5, safeMax: 5.5, warnMin: -2.5, warnMax: 6.5, scaleMin: -3, scaleMax: 7, rangeText: '+0.5 ~ +5.5 dBm' },
		temp: { title: 'BOSA 模块温度', unit: '°C', digits: 1, safeMin: 5, safeMax: 65, warnMin: 0, warnMax: 75, scaleMin: 0, scaleMax: 85, rangeText: '5 ~ 65 °C' },
		bias: { title: '激光偏置电流', unit: 'mA', digits: 2, safeMin: 0, safeMax: 65, warnMin: 0, warnMax: 75, scaleMin: 0, scaleMax: 75, rangeText: '0 ~ 65 mA' },
		vcc: { title: '模块供电电压', unit: 'V', digits: 3, safeMin: 3.13, safeMax: 3.47, warnMin: 3.05, warnMax: 3.55, scaleMin: 2.95, scaleMax: 3.65, rangeText: '3.13 ~ 3.47 V' }
	};
	return specs[kind];
}

function evalDdm(kind, rawVal) {
	var spec = ddmSpec(kind);
	var num = (rawVal === null || rawVal === undefined || rawVal === '') ? NaN : Number(rawVal);
	var hasVal = isFinite(num);
	var tone = 'muted';
	var label = '无读数';
	var pct = 0;

	if (hasVal) {
		pct = Math.round(((num - spec.scaleMin) / (spec.scaleMax - spec.scaleMin)) * 100);
		if (pct < 4) pct = 4;
		if (pct > 100) pct = 100;
		if (num >= spec.safeMin && num <= spec.safeMax) {
			tone = 'ok';
			label = '正常良好';
		} else if (num >= spec.warnMin && num <= spec.warnMax) {
			tone = 'warn';
			label = (kind === 'rx' && num < spec.safeMin) ? '临界弱光' : '接近阈值';
		} else {
			tone = 'err';
			label = (kind === 'rx' && num <= -35) ? '无光 LOS' : '超出阈值';
		}
	}

	return {
		title: spec.title,
		num: hasVal ? num : null,
		hasVal: hasVal,
		pct: pct,
		valueText: hasVal ? (num.toFixed(spec.digits) + ' ' + spec.unit) : '-- ' + spec.unit,
		tone: tone,
		assessment: label,
		rangeText: spec.rangeText
	};
}

function fttrModeLabel(mode) {
	var key = mode ? String(mode).toLowerCase() : '';
	var map = {
		gpon_sym_2g5: 'GPON-SYM 2.5G 对称',
		gpon: 'GPON 2.5G/1.25G',
		xgpon: 'XG-PON 10G/2.5G'
	};
	return map[key] || (mode ? String(mode).toUpperCase() : 'GPON-SYM 2.5G');
}

function fttrState(fttr) {
	if (!fttr || !fttr.present)
		return { tone: 'muted', title: '未配置 FTTR' };
	var zx = fttr.zx279201 || {};
	var bosa = fttr.bosa || {};
	var txOff = (zx.tx_disable === undefined) ? true : flagOn(zx.tx_disable);
	if (!flagOn(zx.ready))
		return { tone: 'err', title: 'ZX279201 未就绪' };
	if (!flagOn(bosa.present))
		return { tone: 'warn', title: 'UX3326S 未响应' };
	if (txOff)
		return { tone: 'info', title: flagOn(bosa.calibrated) ? '已校准 · 激光安全锁定' : '仅监测 · 激光安全关闭' };
	return { tone: 'ok', title: 'Mini-OLT 下行激活' };
}

function badge(tone, text, showDot) {
	var cls = 'zont-pill' + (tone && tone !== 'muted' ? (' is-' + tone) : '');
	var children = [];
	if (showDot !== false)
		children.push(E('span', { 'class': 'zont-dot' }));
	children.push(E('span', {}, String(text || '-')));
	return E('span', { 'class': cls }, children);
}

var SVG_NS = 'http://www.w3.org/2000/svg';

function svgIcon(name, size) {
	var px = size || 17;
	var svg = document.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', String(px));
	svg.setAttribute('height', String(px));
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '1.75');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');

	var add = function(tag, attrs) {
		var el = document.createElementNS(SVG_NS, tag);
		Object.keys(attrs).forEach(function(k) { el.setAttribute(k, String(attrs[k])); });
		svg.appendChild(el);
	};

	if (name === 'fiber') {
		add('circle', { cx: 12, cy: 12, r: 9 });
		add('circle', { cx: 12, cy: 12, r: 3 });
		add('path', { d: 'M12 3v3M12 18v3M3 12h3M18 12h3' });
	} else if (name === 'cpu') {
		add('rect', { x: 6, y: 6, width: 12, height: 12, rx: 2 });
		add('rect', { x: 9.5, y: 9.5, width: 5, height: 5, rx: 0.8 });
		add('path', { d: 'M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4' });
	} else if (name === 'port-eth') {
		add('rect', { x: 3, y: 5, width: 18, height: 14, rx: 2 });
		add('path', { d: 'M7 5v4M10.3 5v4M13.7 5v4M17 5v4M8 15h8' });
	} else if (name === 'port-opt') {
		add('rect', { x: 3, y: 6, width: 18, height: 12, rx: 2 });
		add('circle', { cx: 12, cy: 12, r: 2.8 });
		add('path', { d: 'M6 12h1.8M16.2 12H18' });
	} else if (name === 'laser') {
		add('path', { d: 'M12 3v3M12 18v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M3 12h3M18 12h3M4.9 19.1L7 17M17 7l2.1-2.1' });
		add('circle', { cx: 12, cy: 12, r: 3.2 });
	} else if (name === 'activity') {
		add('polyline', { points: '3 12 7.5 12 10.5 5 13.5 19 16.5 12 21 12' });
	} else if (name === 'sliders') {
		add('line', { x1: 4, y1: 6, x2: 20, y2: 6 });
		add('line', { x1: 4, y1: 12, x2: 20, y2: 12 });
		add('line', { x1: 4, y1: 18, x2: 20, y2: 18 });
		add('circle', { cx: 9, cy: 6, r: 2 });
		add('circle', { cx: 15, cy: 12, r: 2 });
		add('circle', { cx: 10, cy: 18, r: 2 });
	} else if (name === 'wrench') {
		add('path', { d: 'M14.7 6.3a4 4 0 0 0-5.4 5.4l-5.6 5.6a1.6 1.6 0 0 0 2.3 2.3l5.6-5.6a4 4 0 0 0 5.4-5.4l-2.3 2.3-2.3-2.3 2.3-2.3z' });
	} else if (name === 'shield') {
		add('path', { d: 'M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z' });
		add('polyline', { points: '9 12 11.2 14.2 15.5 9.8' });
	} else if (name === 'terminal') {
		add('rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 });
		add('polyline', { points: '7 9.5 10.5 12.5 7 15.5' });
		add('line', { x1: 12.5, y1: 15.5, x2: 17, y2: 15.5 });
	} else if (name === 'network') {
		add('rect', { x: 2.5, y: 4, width: 19, height: 12, rx: 2 });
		add('path', { d: 'M8 20h8M12 16v4' });
	} else if (name === 'arrow-right') {
		add('line', { x1: 5, y1: 12, x2: 19, y2: 12 });
		add('polyline', { points: '13 6 19 12 13 18' });
	}

	return svg;
}

function pillCta(label, href, variant) {
	var cls = 'zont-pill-cta' + (variant === 'dark' ? ' is-dark' : '');
	return E('a', { 'class': cls, 'href': href }, [
		E('span', {}, label),
		svgIcon('arrow-right', 13)
	]);
}

return baseclass.extend({
	ensureCss: ensureCss,
	parseJsonSafe: parseJsonSafe,
	loadCachedSnapshot: loadCachedSnapshot,
	pollTelemetry: pollTelemetry,
	reloadNetworkIncremental: reloadNetworkIncremental,
	execMgr: execMgr,
	execMgrJson: execMgrJson,
	execNpuStatus: execNpuStatus,
	downloadTmpFile: downloadTmpFile,
	notify: notify,
	flagOn: flagOn,
	fmtBytes: fmtBytes,
	fmtBps: fmtBps,
	fmtNum: fmtNum,
	fmtUptime: fmtUptime,
	modeLabel: modeLabel,
	oltVendorLabel: oltVendorLabel,
	humanState: humanState,
	parseCalibA260: parseCalibA260,
	rxScalePct: rxScalePct,
	evalDdm: evalDdm,
	fttrModeLabel: fttrModeLabel,
	fttrState: fttrState,
	badge: badge,
	svgIcon: svgIcon,
	pillCta: pillCta
});
