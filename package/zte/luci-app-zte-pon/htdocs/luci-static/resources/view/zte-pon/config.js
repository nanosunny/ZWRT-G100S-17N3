'use strict';
'require view';
'require dom';
'require form';
'require fs';
'require uci';
'require ui';
'require zte-pon.api as api';

function validSn(section_id, value) {
	if (!value)
		return true;
	var s = String(value).trim();
	if (!s)
		return true;
	if (/^[A-Za-z0-9]{4}[0-9A-Fa-f]{8}$/.test(s) || /^[0-9A-Fa-f]{16}$/.test(s))
		return true;
	return '请输入 12 位光猫 SN（例如 ZTEG12345678）或 16 位十六进制 SN。';
}

function validGemport(section_id, value) {
	if (!value)
		return true;
	var s = String(value).trim();
	if (!s || s.toLowerCase() === 'auto')
		return true;
	if (/^\d+$/.test(s)) {
		var n = parseInt(s, 10);
		if (n >= 0 && n <= 65534)
			return true;
	}
	return '请输入 "auto"（自动协商）或 0–65534 之间的整数 GEM Port ID。';
}

function validMac(section_id, value) {
	if (!value)
		return true;
	var s = String(value).trim();
	if (!s)
		return true;
	var hex = '';
	if (/^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(s) ||
	    /^([0-9A-Fa-f]{2}-){5}[0-9A-Fa-f]{2}$/.test(s)) {
		hex = s.replace(/[:-]/g, '');
	} else if (/^[0-9A-Fa-f]{12}$/.test(s)) {
		hex = s;
	} else {
		return '请输入有效的单播 MAC 地址（例如 AA:BB:CC:DD:EE:FF）。';
	}
	if (/^0{12}$/.test(hex) || (parseInt(hex.slice(0, 2), 16) & 1) !== 0)
		return 'MAC 地址必须为非零单播地址。';
	return true;
}

function validIfname(section_id, value) {
	if (!value)
		return true;
	if (/^[a-zA-Z0-9_.-]{1,15}$/.test(value))
		return true;
	return '无效的网络接口名（仅允许 1–15 位字母、数字、_、.、-）。';
}

function validKeepalive(section_id, value) {
	if (!value)
		return true;
	var s = String(value).trim();
	if (!s || /^\d+(\s+\d+)?$/.test(s))
		return true;
	return '请输入有效的保活参数（例如 "6 30" 或 "0"）。';
}

function validHex6(section_id, value) {
	if (!value || /^[0-9A-Fa-f]{6}$/.test(value))
		return true;
	return '请输入 6 位十六进制字符（例如电信 111111）。';
}

function validPsk(section_id, value) {
	if (!value)
		return true;
	var s = String(value).trim();
	if (!s)
		return true;
	var lc = s.toLowerCase();
	if (lc === 'sn_sn' || lc === 'auto' || lc === 'zero' || lc === 'zeros' || /^[0-9A-Fa-f]{32}$/.test(s))
		return true;
	return '请输入 "sn_sn"、"zero" 或 32 位十六进制密钥。';
}

function validOmcc(section_id, value) {
	if (!value)
		return true;
	var trimmed = String(value).trim();
	if (!trimmed)
		return true;
	var num = Number(trimmed);
	if (isFinite(num) && Math.floor(num) === num && num >= 0x80 && num <= 0xff)
		return true;
	return 'OMCC 版本需在 0x80 到 0xff 之间（例如 0xa0 或 0xb4）。';
}

function validRegId(section_id, value) {
	if (!value)
		return true;
	if (value.length <= 36 || (/^[0-9A-Fa-f]{2,72}$/.test(value) && value.length % 2 === 0))
		return true;
	return '注册密码最多 36 位字符，或偶数位十六进制（最长 72 位）。';
}

function shortEquipId(model) {
	if (!model)
		return '';
	var parts = String(model).trim().split(/\s+/);
	var last = parts[parts.length - 1] || String(model);
	return last.slice(0, 20);
}

function getFirewallDefaultsSid() {
	var secs = uci.sections('firewall', 'defaults') || [];
	return secs.length ? secs[0]['.name'] : null;
}

function ensureFirewallDefaultsSid() {
	var sid = getFirewallDefaultsSid();
	return sid ? sid : uci.add('firewall', 'defaults');
}

function getFirewallWanZoneSid() {
	var zones = uci.sections('firewall', 'zone') || [];
	for (var i = 0; i < zones.length; i++) {
		if (zones[i].name === 'wan')
			return zones[i]['.name'];
	}
	for (var j = 0; j < zones.length; j++) {
		var nets = zones[j].network;
		if (nets === 'wan' || (Array.isArray(nets) && nets.indexOf('wan') !== -1))
			return zones[j]['.name'];
	}
	return null;
}

function ensureNetworkWanSection() {
	if (!uci.get('network', 'wan'))
		uci.add('network', 'interface', 'wan');
	return 'wan';
}

return view.extend({
	statusData: null,
	loadError: null,
	formMap: null,
	headerRightEl: null,
	activeScenario: 'router',

	buildHeaderBadges: function() {
		var st = this.statusData || {};
		var drv = st.driver || {};
		var pond = st.pond || {};
		var hs = api.humanState(drv, pond);

		var fwSid = getFirewallDefaultsSid();
		var fcVal = fwSid ? uci.get('firewall', fwSid, 'fullcone') : null;
		var fcOn = (String(fcVal) === '2' || String(fcVal) === '1');
		var swOn = fwSid ? api.flagOn(uci.get('firewall', fwSid, 'flow_offloading')) : false;
		var hwOn = fwSid ? api.flagOn(uci.get('firewall', fwSid, 'flow_offloading_hw')) : false;

		return [
			api.badge(hs.tone, hs.title),
			api.badge(fcOn ? 'ok' : 'muted', fcOn ? '全锥型 NAT' : '对称 NAT'),
			api.badge((swOn && hwOn) ? 'ok' : (swOn ? 'info' : 'muted'),
				(swOn && hwOn) ? 'NPU 硬件卸载' : (swOn ? '软件卸载' : '卸载关闭'))
		];
	},

	load: function() {
		var self = this;
		api.ensureCss();
		return Promise.all([
			api.pollTelemetry(api.loadCachedSnapshot(), true).then(function(st) {
				self.loadError = null;
				return st || {};
			}).catch(function(err) {
				self.loadError = err && err.message ? err.message : String(err);
				return {};
			}),
			uci.load('pon'),
			uci.load('firewall').catch(function() { return null; }),
			uci.load('network').catch(function() { return null; })
		]).then(function(res) {
			if (!uci.get('pon', 'main'))
				uci.add('pon', 'pon', 'main');
			return res[0] || {};
		});
	},

	render: function(data) {
		var self = this;
		this.statusData = data || {};
		var fac = this.statusData.factory || {};
		var netdevs = this.statusData.netdevs || {};
		var ponName = (netdevs.pon && netdevs.pon.name) || uci.get('pon', 'main', 'device') || 'pon';

		if (uci.get('pon', 'main', 'serial_number') || uci.get('pon', 'main', 'macaddr'))
			this.activeScenario = 'clone';
		else if (!uci.get('network', 'wan', 'proto') || uci.get('network', 'wan', 'proto') === 'none')
			this.activeScenario = 'bridge';

		var m = new form.Map('pon', '光猫配置', '');
		this.formMap = m;

		var s = m.section(form.NamedSection, 'main', 'pon');
		s.anonymous = true;
		s.addremove = false;

		s.tab('auth', '基础接入与认证');
		s.tab('wan_nat', '宽带拨号与全锥型 NAT');
		s.tab('identity', '设备克隆与出厂标识');
		s.tab('advanced', '光模块与协议微调');

		var o;

		/* Tab 1: 基础接入与认证 */
		o = s.taboption('auth', form.Flag, 'enabled', '启用内置光猫',
			'正常光纤上网保持开启；取消勾选将停止 zte-pond 并关闭激光发射器。');
		o.default = '1';
		o.rmempty = false;
		o.cfgvalue = function(section_id) {
			return uci.get('pon', section_id, 'enabled') === '0' ? '0' : '1';
		};

		o = s.taboption('auth', form.ListValue, 'mode', '光猫工作制式',
			'选择与入户光纤局端一致的 PON 制式（千兆/万兆宽带通常为 XG-PON，存量线路多为 GPON）。');
		o.value('xgpon', 'XG-PON 万兆光口（下行 10G / 上行 2.5G）');
		o.value('gpon', 'GPON 千兆光口（下行 2.5G / 上行 1.25G）');
		o.value('xgspon', 'XGS-PON 对称万兆（10G / 10G）');
		o.value('epon', '1G-EPON（1.25G 对称）');
		o.value('10gepon_asym', '10G-EPON 非对称（10G / 1G）');
		o.value('10gepon_sym', '10G-EPON 对称（10G / 10G）');
		o.default = 'xgpon';
		o.rmempty = false;
		o.cfgvalue = function(section_id) {
			var v = uci.get('pon', section_id, 'mode');
			return v === '10gepon' ? '10gepon_asym' : (v || 'xgpon');
		};

		o = s.taboption('auth', form.Value, 'gemport', 'GEM 通道绑定 (GEM Port)',
			'推荐保持 "auto" 自动协商局端下发的 GEM Port；特殊诊断时可指定 0–65534 整数。');
		o.value('auto', 'auto — 自动协商（推荐）');
		o.default = 'auto';
		o.placeholder = 'auto';
		o.validate = validGemport;
		o.rmempty = false;
		o.cfgvalue = function(section_id) {
			var v = uci.get('pon', section_id, 'gemport');
			return (v !== null && v !== undefined && String(v).trim() !== '') ? String(v).trim() : 'auto';
		};

		o = s.taboption('auth', form.Value, 'serial_number', '光猫序列号 (PON SN)',
			'12 位字符（如 ZTEG12345678）或 16 位十六进制。留空自动使用本机出厂 SN（' + (fac.sn || '-') + '）。');
		o.placeholder = fac.sn || 'ZTEG12345678';
		o.validate = validSn;
		o.rmempty = true;

		o = s.taboption('auth', form.Value, 'loid', '宽带逻辑标识 (LOID)',
			'中国电信 / 联通常用的光猫逻辑注册账号（最多 24 位），印于原光猫底标或装维工单。');
		o.datatype = 'maxlength(24)';
		o.placeholder = fac.loid || '';
		o.rmempty = true;

		o = s.taboption('auth', form.Value, 'loid_password', 'LOID 认证密码',
			'部分省份需配合 LOID 填写密码（最多 12 位），运营商未要求时留空即可。');
		o.password = true;
		o.datatype = 'maxlength(12)';
		o.rmempty = true;

		o = s.taboption('auth', form.Value, 'registration_id', 'Registration ID / Password',
			'中国移动或 XG-PON/GPON Password 认证地区使用（最多 36 位字符或 72 位 Hex）。');
		o.password = true;
		o.validate = validRegId;
		o.rmempty = true;

		o = s.taboption('auth', form.Value, 'operator_id', '运营商代码 (Operator ID)',
			'电信 CTC、移动 CMCC、联通 CUCC。');
		o.datatype = 'maxlength(4)';
		o.placeholder = 'CTC';
		o.rmempty = true;

		/* Tab 2: 宽带拨号与全锥型 NAT */
		o = s.taboption('wan_nat', form.ListValue, '_fw_fullcone', '全锥型 NAT (FullCone NAT)',
			'修改仅增量重载防火墙，不中断光纤且不触发 90 秒回滚等待。显著改善主机/PC 联机 NAT 类型。');
		o.value('0', '关闭（标准对称 NAT）');
		o.value('2', '高性能全锥型 NAT（推荐）');
		o.default = '0';
		o.rmempty = false;
		o.cfgvalue = function() {
			var sid = getFirewallDefaultsSid();
			var v = sid ? uci.get('firewall', sid, 'fullcone') : null;
			return (String(v) === '2' || String(v) === '1') ? '2' : '0';
		};
		o.write = function(section_id, value) {
			var sid = ensureFirewallDefaultsSid();
			uci.set('firewall', sid, 'fullcone', value === '2' ? '2' : '0');
		};
		o.remove = function() {
			var sid = getFirewallDefaultsSid();
			if (sid) uci.set('firewall', sid, 'fullcone', '0');
		};

		o = s.taboption('wan_nat', form.ListValue, '_fw_offload', 'NPU 硬件流表卸载',
			'开启 ZX279133 NPU ZCAM 硬件卸载可实现万兆光口至 2.5G LAN1 线速接近零 CPU 转发。');
		o.value('0', '关闭（纯 CPU 转发）');
		o.value('1', '软件流卸载');
		o.value('2', 'NPU 硬件流卸载（推荐）');
		o.default = '2';
		o.rmempty = false;
		o.cfgvalue = function() {
			var sid = getFirewallDefaultsSid();
			if (!sid) return '0';
			var sw = api.flagOn(uci.get('firewall', sid, 'flow_offloading'));
			var hw = api.flagOn(uci.get('firewall', sid, 'flow_offloading_hw'));
			return (sw && hw) ? '2' : (sw ? '1' : '0');
		};
		o.write = function(section_id, value) {
			var sid = ensureFirewallDefaultsSid();
			uci.set('firewall', sid, 'flow_offloading', value === '0' ? '0' : '1');
			uci.set('firewall', sid, 'flow_offloading_hw', value === '2' ? '1' : '0');
		};
		o.remove = function() {
			var sid = getFirewallDefaultsSid();
			if (sid) {
				uci.set('firewall', sid, 'flow_offloading', '0');
				uci.set('firewall', sid, 'flow_offloading_hw', '0');
			}
		};

		o = s.taboption('wan_nat', form.Flag, '_fw_mtu_fix', 'WAN 口 MSS 钳制 (MTU Fix)',
			'PPPoE 拨号建议开启，避免 MTU 1492 分片异常导致部分 HTTPS 站点加载卡顿。');
		o.default = '1';
		o.rmempty = false;
		o.cfgvalue = function() {
			var sid = getFirewallWanZoneSid();
			return (sid && api.flagOn(uci.get('firewall', sid, 'mtu_fix'))) ? '1' : '0';
		};
		o.write = function(section_id, value) {
			var sid = getFirewallWanZoneSid();
			if (sid) uci.set('firewall', sid, 'mtu_fix', value === '1' ? '1' : '0');
		};
		o.remove = function() {
			var sid = getFirewallWanZoneSid();
			if (sid) uci.set('firewall', sid, 'mtu_fix', '0');
		};

		o = s.taboption('wan_nat', form.Flag, '_fw_synflood', 'SYN Flood 泛洪防护',
			'启用防火墙 TCP SYN 限速保护（firewall.@defaults[0].synflood_protect）。');
		o.default = '1';
		o.rmempty = false;
		o.cfgvalue = function() {
			var sid = getFirewallDefaultsSid();
			if (!sid) return '1';
			var v = uci.get('firewall', sid, 'synflood_protect');
			if (v == null) v = uci.get('firewall', sid, 'syn_flood');
			return v == null ? '1' : (api.flagOn(v) ? '1' : '0');
		};
		o.write = function(section_id, value) {
			var sid = ensureFirewallDefaultsSid();
			uci.set('firewall', sid, 'synflood_protect', value === '1' ? '1' : '0');
			if (uci.get('firewall', sid, 'syn_flood') != null)
				uci.unset('firewall', sid, 'syn_flood');
		};
		o.remove = function() {
			var sid = getFirewallDefaultsSid();
			if (sid) uci.set('firewall', sid, 'synflood_protect', '0');
		};

		o = s.taboption('wan_nat', form.Value, '_net_wan_dev', 'WAN 绑定光口子接口 / VLAN',
			'例如上网 VLAN 为 41 则填 ' + ponName + '.41；无 VLAN 标签填 ' + ponName + '。');
		o.placeholder = ponName + '.41';
		o.validate = validIfname;
		o.rmempty = true;
		o.cfgvalue = function() {
			var dev = uci.get('network', 'wan', 'device');
			if (dev == null) dev = uci.get('network', 'wan', 'ifname');
			return dev || '';
		};
		o.write = function(section_id, value) {
			ensureNetworkWanSection();
			uci.set('network', 'wan', 'device', String(value).trim());
		};
		o.remove = function() {
			if (uci.get('network', 'wan', 'device') != null)
				uci.unset('network', 'wan', 'device');
		};

		var curWanProto = uci.get('network', 'wan', 'proto') || 'pppoe';
		o = s.taboption('wan_nat', form.ListValue, '_net_wan_proto', 'WAN 接入协议',
			'路由拨号选 PPPoE；IPoE/动态专线选 DHCP；纯二层桥接给下游软路由可设「不拨号（纯桥接）」。');
		o.value('pppoe', 'PPPoE 宽带拨号');
		o.value('dhcp', 'DHCP 自动获取');
		o.value('static', '静态 IP');
		o.value('none', '不拨号（纯光猫桥接模式）');
		if (['pppoe', 'dhcp', 'static', 'none'].indexOf(curWanProto) === -1)
			o.value(curWanProto, curWanProto + '（当前）');
		o.default = 'pppoe';
		o.rmempty = false;
		o.cfgvalue = function() {
			return uci.get('network', 'wan', 'proto') || 'pppoe';
		};
		o.write = function(section_id, value) {
			ensureNetworkWanSection();
			uci.set('network', 'wan', 'proto', value);
		};
		o.remove = function() {};

		o = s.taboption('wan_nat', form.Value, '_net_wan_user', 'PPPoE 宽带账号');
		o.depends('_net_wan_proto', 'pppoe');
		o.rmempty = true;
		o.cfgvalue = function() { return uci.get('network', 'wan', 'username') || ''; };
		o.write = function(section_id, value) {
			ensureNetworkWanSection();
			uci.set('network', 'wan', 'username', value);
		};
		o.remove = function(section_id) {
			if (this.isActive(section_id) && uci.get('network', 'wan', 'username') != null)
				uci.unset('network', 'wan', 'username');
		};

		o = s.taboption('wan_nat', form.Value, '_net_wan_pass', 'PPPoE 宽带密码');
		o.password = true;
		o.depends('_net_wan_proto', 'pppoe');
		o.rmempty = true;
		o.cfgvalue = function() { return uci.get('network', 'wan', 'password') || ''; };
		o.write = function(section_id, value) {
			ensureNetworkWanSection();
			uci.set('network', 'wan', 'password', value);
		};
		o.remove = function(section_id) {
			if (this.isActive(section_id) && uci.get('network', 'wan', 'password') != null)
				uci.unset('network', 'wan', 'password');
		};

		o = s.taboption('wan_nat', form.ListValue, '_net_wan_ipv6', 'IPv6 前缀获取');
		o.value('1', '自动开启（推荐）');
		o.value('auto', '自动 (wan6)');
		o.value('0', '关闭');
		o.default = 'auto';
		o.rmempty = false;
		o.cfgvalue = function() {
			var v = uci.get('network', 'wan', 'ipv6');
			return (v === '0' || v === 0) ? '0' : ((v === '1' || v === 1) ? '1' : 'auto');
		};
		o.write = function(section_id, value) {
			ensureNetworkWanSection();
			uci.set('network', 'wan', 'ipv6', value);
		};
		o.remove = function() {};

		o = s.taboption('wan_nat', form.Value, '_net_wan_keepalive', 'PPPoE LCP 保活检测',
			'格式「失败次数 间隔秒数」，如 "6 30"。');
		o.placeholder = '6 30';
		o.depends('_net_wan_proto', 'pppoe');
		o.validate = validKeepalive;
		o.rmempty = true;
		o.cfgvalue = function() { return uci.get('network', 'wan', 'keepalive') || ''; };
		o.write = function(section_id, value) {
			ensureNetworkWanSection();
			uci.set('network', 'wan', 'keepalive', String(value).trim());
		};
		o.remove = function(section_id) {
			if (this.isActive(section_id) && uci.get('network', 'wan', 'keepalive') != null)
				uci.unset('network', 'wan', 'keepalive');
		};

		/* Tab 3: 设备克隆与出厂标识 */
		o = s.taboption('identity', form.Value, 'macaddr', '光口克隆 MAC 地址',
			'EPON 或绑定光猫 MAC 的地区填写；留空使用本机出厂 MAC（' + (fac.mac || '-') + '）。');
		o.placeholder = fac.mac || 'AA:BB:CC:DD:EE:FF';
		o.validate = validMac;
		o.rmempty = true;

		o = s.taboption('identity', form.Value, 'vendor_id', '厂商代码 (Vendor ID)',
			'4 位大写字母（如 ZTEG / HWTC），留空自动按 SN 前 4 位派生。');
		o.datatype = 'rangelength(4,4)';
		o.placeholder = fac.vendor_id || 'ZTEG';
		o.rmempty = true;

		o = s.taboption('identity', form.Value, 'equipment_id', '设备型号 (Equipment ID)',
			'OMCI ME 257 上报型号（最多 20 字符）。');
		o.datatype = 'maxlength(20)';
		o.placeholder = shortEquipId(fac.model) || 'G100S-17N3';
		o.rmempty = true;

		o = s.taboption('identity', form.Value, 'hardware_version', '硬件版本号',
			'OMCI ME 256 上报硬件版本（最多 14 字符）。');
		o.datatype = 'maxlength(14)';
		o.placeholder = fac.hw_ver || 'V1.0';
		o.rmempty = true;

		o = s.taboption('identity', form.Value, 'software_version_a', '固件版本（主槽 A）');
		o.datatype = 'maxlength(14)';
		o.placeholder = 'V6.0.10P1N1';
		o.rmempty = true;

		o = s.taboption('identity', form.Value, 'software_version_b', '固件版本（备槽 B）');
		o.datatype = 'maxlength(14)';
		o.placeholder = 'V6.0.10P1N1';
		o.rmempty = true;

		o = s.taboption('identity', form.Value, 'omcc_version', 'OMCC 协议版本',
			'默认自动（GPON=0xa0, XG-PON=0xb4）；华为老局端兼容可指定 0xa0。');
		o.value('', '自动匹配制式（推荐）');
		o.value('0x86', '0x86 (ITU-T G.984/G.988 基础版)');
		o.value('0xa0', '0xa0 (ITU-T G.988 标准版 / 华为兼容)');
		o.value('0xb0', '0xb0 (G.988 扩展版)');
		o.value('0xb4', '0xb4 (G.988 XG-PON / XGS-PON)');
		o.value('0xc0', '0xc0 (G.988 扩展 v2)');
		o.validate = validOmcc;
		o.rmempty = true;

		o = s.taboption('identity', form.Value, 'ge_ports', '上报虚拟 UNI 千兆口数 (1–8)');
		o.datatype = 'range(1,8)';
		o.placeholder = '4';
		o.rmempty = true;

		o = s.taboption('identity', form.Button, '_sync_factory', '一键回填本机 mtd3 出厂标识',
			'本机出厂型号：' + (fac.model || '-') + ' · 出厂 SN：' + (fac.sn || '-') + ' · 出厂 MAC：' + (fac.mac || '-') + '（仅填充空白项，不覆盖已填的克隆值）。');
		o.inputtitle = '从出厂分区补全空白字段';
		o.inputstyle = 'neutral';
		o.onclick = function() {
			return api.execMgrJson('sync-factory').then(function(res) {
				api.notify('info', '已从出厂分区补全空白字段（SN：' + ((res && res.sn) || '-') + '）。');
				window.location.reload();
			}).catch(function(err) {
				api.notify('error', '读取出厂信息失败：' + (err && err.message ? err.message : String(err)));
			});
		};

		/* Tab 4: 光模块与协议微调 */
		o = s.taboption('advanced', form.Flag, 'auto_calibrate', '开机自动加载 BOSA 校准表',
			'开机时自动将原厂光模块功率校准表写入 GN28L95，请保持开启。');
		o.default = '1';
		o.rmempty = false;
		o.cfgvalue = function(section_id) {
			return uci.get('pon', section_id, 'auto_calibrate') === '0' ? '0' : '1';
		};

		o = s.taboption('advanced', form.Value, 'device', '光口网络接口名');
		o.placeholder = ponName;
		o.validate = validIfname;
		o.rmempty = true;

		o = s.taboption('advanced', form.Value, 'i2c_bus', 'BOSA I2C 总线号（留空自动探测）');
		o.datatype = 'uinteger';
		o.placeholder = '自动探测';
		o.rmempty = true;

		o = s.taboption('advanced', form.Flag, 'disable_enhanced_security', '关闭增强安全握手 (ME 332)',
			'仅极少数不兼容 ME 332 的老旧局端排障使用，正常线路保持关闭。');
		o.default = '0';
		o.rmempty = false;
		o.cfgvalue = function(section_id) {
			return api.flagOn(uci.get('pon', section_id, 'disable_enhanced_security')) ? '1' : '0';
		};

		o = s.taboption('advanced', form.ListValue, 'enh_sec_mode', 'ME 332 增强安全协商模式');
		o.value('auto', '自动协商（兼容 AES-CMAC / 华为 HMAC-SHA256 / 中兴 17B）');
		o.value('itu-hmac-sha256', 'ITU-HMAC-SHA256（华为 MA5800）');
		o.value('itu', 'ITU-T G.988 标准 16B AES-CMAC');
		o.value('zte', '中兴局端 17B AES-CMAC');
		o.default = 'auto';
		o.rmempty = false;
		o.cfgvalue = function(section_id) {
			return uci.get('pon', section_id, 'enh_sec_mode') || 'auto';
		};

		o = s.taboption('advanced', form.Value, 'enh_sec_psk', 'ME 332 预共享密钥 (PSK)');
		o.password = true;
		o.placeholder = 'sn_sn';
		o.validate = validPsk;
		o.rmempty = true;

		o = s.taboption('advanced', form.ListValue, 'omci_tx_mode', '内核 OMCI 发送通道');
		o.value('5', '5 — 双通道自动（推荐）');
		o.value('0', '0 — 原生硬件 FIFO');
		o.value('1', '1 — UGEM DMA 环形队列');
		o.value('2', '2 — 双路镜像');
		o.default = '5';
		o.rmempty = false;
		o.cfgvalue = function(section_id) {
			var v = uci.get('pon', section_id, 'omci_tx_mode');
			return (v != null && String(v) !== '') ? String(v) : '5';
		};

		o = s.taboption('advanced', form.ListValue, 'omci_ik_mode', 'OMCI 完整性密钥激活时机');
		o.value('1', '1 — SetResp 下一帧激活（推荐）');
		o.value('0', '0 — 立即激活');
		o.value('2', '2 — SetResp+AVC 后激活');
		o.default = '1';
		o.rmempty = false;
		o.cfgvalue = function(section_id) {
			var v = uci.get('pon', section_id, 'omci_ik_mode');
			return (v != null && String(v) !== '') ? String(v) : '1';
		};

		o = s.taboption('advanced', form.ListValue, 'oam_operator', 'EPON 扩展 OAM 运营商规范');
		o.value('ctc', '中国电信 (CTC)');
		o.value('cmcc', '中国移动 (CMCC)');
		o.value('cucc', '中国联通 (CUCC)');
		o.value('standard', 'IEEE 802.3ah 标准');
		o.default = 'ctc';
		o.rmempty = false;
		o.cfgvalue = function(section_id) {
			return uci.get('pon', section_id, 'oam_operator') || 'ctc';
		};

		o = s.taboption('advanced', form.Value, 'ctc_oui', 'EPON 扩展 OAM OUI');
		o.placeholder = '111111';
		o.validate = validHex6;
		o.rmempty = true;

		this.headerRightEl = E('div', { 'class': 'zont-header-right' }, this.buildHeaderBadges());
		var headerEl = E('div', { 'class': 'zont-header' }, [
			E('div', { 'class': 'zont-header-left' }, [
				E('div', { 'class': 'zont-header-icon' }, [ api.svgIcon('sliders', 19) ]),
				E('div', {}, [
					E('div', { 'class': 'zont-kicker' }, 'ONT CONFIGURATION · ZERO-ROLLBACK INCREMENTAL APPLY'),
					E('h2', { 'class': 'zont-header-title' }, '光猫配置'),
					E('div', { 'class': 'zont-header-sub' },
						'按场景快速切换路由拨号、硬件桥接或设备克隆；采用定向 UCI 提交，告别 90 秒回滚等待，修改 NAT/防火墙零断纤。')
				])
			]),
			this.headerRightEl
		]);

		return m.render().then(function(mapNode) {
			var switchTab = function(tabId) {
				var tabLink = mapNode.querySelector('.cbi-tabmenu li[data-tab="' + tabId + '"] a');
				if (tabLink) tabLink.click();
			};

			var modeCards = [
				{ id: 'router', tab: 'wan_nat', title: '1. 宽带路由拨号', tag: 'PPPoE / FullCone', desc: '由 G100S 直接完成光猫注册、PPPoE 拨号、全锥型 NAT 与 NPU 硬件流表卸载。' },
				{ id: 'bridge', tab: 'auth', title: '2. 纯光猫硬件桥接', tag: 'D-13 L2BR', desc: '本机仅负责 PON 注册并将 pon.<VLAN> 桥接至 2.5G LAN1，由下游主路由拨号。' },
				{ id: 'clone', tab: 'identity', title: '3. 运营商设备克隆', tag: 'SN / MAC / Vendor', desc: '替代原厂光猫时克隆旧猫 SN、MAC、厂商 ID 与型号，或一键回填 mtd3 出厂参数。' }
			];

			var cardEls = [];
			modeCards.forEach(function(mc) {
				var el = E('div', {
					'class': 'zont-mode-card' + (self.activeScenario === mc.id ? ' is-active' : ''),
					'click': function() {
						self.activeScenario = mc.id;
						cardEls.forEach(function(c, idx) {
							c.className = 'zont-mode-card' + (modeCards[idx].id === mc.id ? ' is-active' : '');
						});
						switchTab(mc.tab);
					}
				}, [
					E('div', { 'class': 'zont-mode-title' }, [
						E('span', {}, mc.title),
						E('span', { 'class': 'zont-port-tag' }, mc.tag)
					]),
					E('div', { 'class': 'zont-mode-desc' }, mc.desc)
				]);
				cardEls.push(el);
			});

			var hashTab = String(window.location.hash || '').replace(/^#/, '');
			if (hashTab && /^(auth|wan_nat|identity|advanced)$/.test(hashTab))
				window.setTimeout(function() { switchTab(hashTab); }, 0);

			return E('div', { 'class': 'zont-page' }, [
				headerEl,
				self.loadError ? E('div', { 'class': 'alert-message error' }, '状态读取异常：' + self.loadError) : '',
				E('div', { 'class': 'zont-modes' }, cardEls),
				mapNode
			]);
		});
	},

	/* Direct incremental commit + surgical reload (zero 90s uci.apply rollback stall) */
	handleSaveApply: function(ev) {
		var self = this;
		var doApply = function() {
			var changedPon = false;
			var changedFirewall = false;
			var changedNetwork = false;

			return self.handleSave(ev).then(function() {
				return uci.changes();
			}).then(function(changes) {
				var ch = changes || {};
				changedPon = Array.isArray(ch.pon) && ch.pon.length > 0;
				changedFirewall = Array.isArray(ch.firewall) && ch.firewall.length > 0;
				changedNetwork = Array.isArray(ch.network) && ch.network.length > 0;

				var commits = [];
				if (changedPon) commits.push(uci.commit('pon'));
				if (changedFirewall) commits.push(uci.commit('firewall'));
				if (changedNetwork) commits.push(uci.commit('network'));
				return Promise.all(commits);
			}).then(function() {
				if (ui.changes && typeof ui.changes.init === 'function')
					return ui.changes.init();
			}).then(function() {
				var postTasks = [];
				if (changedPon)
					postTasks.push(api.execMgr('apply'));
				if (changedNetwork)
					postTasks.push(api.reloadNetworkIncremental());
				if (changedFirewall)
					postTasks.push(fs.exec('/etc/init.d/firewall', ['reload']).catch(function() {}));
				return Promise.all(postTasks);
			}).then(function() {
				return Promise.all([
					api.pollTelemetry(self.statusData, true).catch(function() { return self.statusData || {}; }),
					uci.load('firewall').catch(function() { return null; })
				]).then(function(res) {
					self.statusData = res[0] || self.statusData || {};
					if (self.headerRightEl)
						dom.content(self.headerRightEl, self.buildHeaderBadges());
				});
			}).then(function() {
				var applied = [];
				if (changedPon) applied.push('光猫 PON 参数（已下发驱动与 zte-pond）');
				if (changedFirewall) applied.push('全锥型 NAT / NPU 卸载（已无感重载防火墙，光纤未中断）');
				if (changedNetwork) applied.push('WAN 拨号接口配置（已增量重载 network）');
				api.notify('info', applied.length
					? ('已立即生效：' + applied.join('；') + '。')
					: '配置未发生变更，无需重载服务。');
			}).catch(function(err) {
				api.notify('error', '保存或应用失败：' + (err && err.message ? err.message : String(err)));
			});
		};

		var prevEnabled = uci.get('pon', 'main', 'enabled');
		var enWidget = document.getElementById('widget.cbid.pon.main.enabled') ||
			document.querySelector('[name="cbid.pon.main.enabled"]');
		if (enWidget && enWidget.type === 'checkbox' && !enWidget.checked && prevEnabled !== '0') {
			ui.showModal('确认停用内置光猫', [
				E('p', {}, '取消勾选「启用内置光猫」将立即关闭激光发射器并断开光纤连接，确认继续？'),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'cbi-button cbi-button-neutral', 'click': ui.hideModal }, '取消'),
					' ',
					E('button', {
						'class': 'cbi-button cbi-button-negative',
						'click': function() { ui.hideModal(); doApply(); }
					}, '确认停用并应用')
				])
			]);
			return Promise.resolve();
		}

		return doApply();
	}
});
