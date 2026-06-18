// js/modules/tts_service.js  —— iOS 自动播放修复版 (fixed)
// 基于原文件，仅针对「发现一：iOS 音频自动播放限制」做最小改动：
//   1) 新增 unlockAudio()：在用户手势内解锁，并复用同一个持久 audio 元素
//   2) 新增 installAutoUnlock()：首次任意交互(pointerdown/touchend/click)自动解锁一次
//   3) play() 复用持久元素而非每次 new Audio()，并对 NotAllowedError 给明确提示
//   4) activateAudioContext() 保留为别名，兼容 tts_settings.js 的旧调用
//
// 【应用方式】用本文件替换 js/modules/tts_service.js 后，在 js/main.js 的初始化处
// （任意 DOMContentLoaded 之后）加一行：
//     MinimaxTTSService.installAutoUnlock();
// 即可。其余模块(video_call/music_player 等)如需解锁，调用 MinimaxTTSService.unlockAudio() 复用。
//
// Minimax TTS 语音合成服务
// language_boost 取值见官方文档: https://platform.minimaxi.com/docs/api-reference/speech-t2a-http

const LANGUAGE_BOOST_MAP = {
    zh: 'Chinese',
    yue: 'Chinese,Yue',
    en: 'English',
    ja: 'Japanese',
    ko: 'Korean',
    es: 'Spanish',
    fr: 'French',
    de: 'German',
    ru: 'Russian',
    pt: 'Portuguese',
    it: 'Italian',
    ar: 'Arabic',
    th: 'Thai',
    vi: 'Vietnamese',
    id: 'Indonesian',
    tr: 'Turkish',
    nl: 'Dutch',
    uk: 'Ukrainian',
    pl: 'Polish'
};

// 一段极短静音 MP3，用于在用户手势内解锁 iOS 音频
const SILENT_MP3 = 'data:audio/mp3;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA//tQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWGluZwAAAA8AAAACAAADhAC7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7v////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////AAAA8UxhdmM1OC4xMzQAAAAAAAAAAAAAAAAkAAAAAAAAAAOEaGMGmgAAAAAAAAAAAAAAAAAAAAD/+xDEAAPAAAGkAAAAIAAANIAAAARMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVQ==';

const MinimaxTTSService = {
    config: {
        enabled: false,
        provider: 'minimax',
        groupId: '',
        apiKey: '',
        domain: 'api.minimaxi.chat',
        model: 'speech-2.8-hd'
    },

    userConfig: {
        enabled: false,
        provider: 'minimax',
        groupId: '',
        apiKey: '',
        domain: 'api.minimaxi.chat',
        model: 'speech-2.8-hd'
    },

    audioCache: new Map(),

    // 持久复用的 audio 元素（关键：避免每次 new Audio() 在 await 后播放被 iOS 拦截）
    _audioEl: null,
    currentPlayKey: null,
    isPaused: false,

    playQueue: [],
    isPlaying: false,

    audioContextActivated: false,
    hasShownAutoplayTip: false,
    _autoUnlockInstalled: false,

    // 取得（惰性创建）持久 audio 元素
    _getAudioEl: function() {
        if (!this._audioEl) {
            const el = new Audio();
            el.preload = 'auto';
            el.setAttribute('playsinline', '');
            el.setAttribute('webkit-playsinline', ''); // 兼容旧版 iOS Safari
            this._audioEl = el;
        }
        return this._audioEl;
    },

    // 兼容旧的 currentAudio 读法
    get currentAudio() { return this._currentAudioPlaying ? this._audioEl : null; },
    set currentAudio(v) { this._currentAudioPlaying = !!v; },

    _dispatchState: function() {
        try {
            document.dispatchEvent(new CustomEvent('ttsStateChange', {
                detail: {
                    currentPlayKey: this.currentPlayKey,
                    isPlaying: !!this._currentAudioPlaying,
                    isPaused: this.isPaused
                }
            }));
        } catch (e) {}
    },

    /**
     * 在用户手势内解锁音频播放权限（iOS 必须）。
     * 复用持久元素播一段静音，解锁后后续 play() 才能在 await 之后正常工作。
     */
    unlockAudio: async function() {
        if (this.audioContextActivated) return true;
        try {
            const el = this._getAudioEl();
            el.src = SILENT_MP3;
            el.volume = 0.01;
            await el.play();
            try { el.pause(); el.currentTime = 0; } catch (_) {}
            el.volume = 1.0;
            this.audioContextActivated = true;
            console.log('[TTS] 音频已解锁');
            return true;
        } catch (err) {
            console.warn('[TTS] 音频解锁失败（需要一次真实用户交互）:', err);
            return false;
        }
    },

    // 兼容别名：tts_settings.js 仍调用 activateAudioContext()
    activateAudioContext: function() { return this.unlockAudio(); },

    /**
     * 首次任意用户交互时自动解锁一次。建议在 main.js 初始化时调用。
     */
    installAutoUnlock: function() {
        if (this._autoUnlockInstalled) return;
        this._autoUnlockInstalled = true;
        const self = this;
        const handler = function() {
            self.unlockAudio().finally(() => {
                document.removeEventListener('pointerdown', handler, true);
                document.removeEventListener('touchend', handler, true);
                document.removeEventListener('click', handler, true);
            });
        };
        document.addEventListener('pointerdown', handler, true);
        document.addEventListener('touchend', handler, true);
        document.addEventListener('click', handler, true);
        console.log('[TTS] 自动解锁监听已安装');
    },

    init: function() {
        this.loadConfig();
        this.loadUserConfig();
        // 安装自动解锁，确保用户随便点一下就解锁
        this.installAutoUnlock();
        console.log('[TTS] 服务已初始化', this.config);
    },

    loadConfig: function() {
        try {
            const saved = localStorage.getItem('minimax_tts_config');
            if (saved) { this.config = { ...this.config, ...JSON.parse(saved) }; }
        } catch (err) { console.error('[TTS] 加载配置失败:', err); }
    },

    loadUserConfig: function() {
        try {
            const saved = localStorage.getItem('minimax_user_tts_config');
            if (saved) { this.userConfig = { ...this.userConfig, ...JSON.parse(saved) }; }
        } catch (err) { console.error('[TTS] 加载用户配置失败:', err); }
    },

    saveConfig: function(newConfig) {
        try {
            this.config = { ...this.config, ...newConfig };
            localStorage.setItem('minimax_tts_config', JSON.stringify(this.config));
            return true;
        } catch (err) { console.error('[TTS] 保存配置失败:', err); return false; }
    },

    saveUserConfig: function(newConfig) {
        try {
            this.userConfig = { ...this.userConfig, ...newConfig };
            localStorage.setItem('minimax_user_tts_config', JSON.stringify(this.userConfig));
            return true;
        } catch (err) { console.error('[TTS] 保存用户配置失败:', err); return false; }
    },

    isConfigured: function() {
        if (!this.config.enabled) return false;
        return !!(this.config.groupId && this.config.apiKey);
    },

    isUserConfigured: function() {
        if (!this.userConfig.enabled) return false;
        return !!(this.userConfig.groupId && this.userConfig.apiKey);
    },

    synthesize: async function(text, voiceId, language = 'auto', options = {}) {
        const forUser = !!options.forUser;
        const cfg = forUser ? this.userConfig : this.config;

        if (forUser) {
            if (!this.isUserConfigured()) throw new Error('用户 TTS 未配置或未启用');
        } else {
            if (!this.isConfigured()) throw new Error('TTS 未配置或未启用');
        }

        const cleanText = this.cleanText(text);
        if (!cleanText) throw new Error('文本为空');

        const speed = Math.min(2, Math.max(0.5, Number(options.speed) || 1));
        const provider = cfg.provider || 'minimax';

        const cacheKey = (forUser ? 'user_' : '') + `${provider}_${cleanText}_${voiceId}_${language}_${speed}`;
        if (this.audioCache.has(cacheKey)) {
            console.log('[TTS] 使用缓存:', cacheKey);
            return this.audioCache.get(cacheKey);
        }

        console.log('[TTS] 开始合成:', { forUser, provider, text: cleanText, voiceId, language });

        try {
            let audioUrl;
            const url = `https://${cfg.domain}/v1/t2a_v2?GroupId=${encodeURIComponent(cfg.groupId)}`;
            const requestBody = {
                model: cfg.model,
                text: cleanText,
                stream: false,
                voice_setting: { voice_id: voiceId, speed: speed, vol: 1, pitch: 0 },
                audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 }
            };
            if (language && language !== 'auto') {
                requestBody.language_boost = LANGUAGE_BOOST_MAP[language] || language;
            }

            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(requestBody)
            });

            if (!response.ok) {
                const errorText = await response.text();
                console.error('[TTS] API 错误:', response.status, errorText);
                throw new Error(`API 请求失败: ${response.status}`);
            }

            const result = await response.json();
            if (result.base_resp && result.base_resp.status_code !== 0) {
                throw new Error(`API 错误: ${result.base_resp.status_msg || '未知错误'}`);
            }
            if (!result || !result.data || !result.data.audio) {
                throw new Error('API 返回格式错误');
            }

            const blob = this.hexToBlob(result.data.audio, 'audio/mpeg');
            audioUrl = URL.createObjectURL(blob);

            this.audioCache.set(cacheKey, audioUrl);
            if (this.audioCache.size > 100) {
                const firstKey = this.audioCache.keys().next().value;
                URL.revokeObjectURL(this.audioCache.get(firstKey));
                this.audioCache.delete(firstKey);
            }
            console.log('[TTS] 合成成功');
            return audioUrl;
        } catch (err) {
            console.error('[TTS] 合成失败:', err);
            throw err;
        }
    },

    /**
     * 播放音频。复用持久 audio 元素，未解锁时尝试现场解锁；
     * 仍被拦截则抛出可读错误，由调用方提示用户先交互一次。
     */
    play: async function(audioUrl, playKey) {
        const el = this._getAudioEl();
        // 停止当前播放
        try { el.pause(); } catch (_) {}
        this.currentPlayKey = playKey || null;
        this.isPaused = false;

        // 解绑旧回调，避免叠加
        el.onended = null;
        el.onerror = null;

        return new Promise((resolve, reject) => {
            el.onended = () => {
                this._currentAudioPlaying = false;
                this.currentPlayKey = null;
                this.isPaused = false;
                this._dispatchState();
                resolve();
            };
            el.onerror = () => {
                this._currentAudioPlaying = false;
                this.currentPlayKey = null;
                this.isPaused = false;
                this._dispatchState();
                reject(new Error('音频播放失败'));
            };

            el.src = audioUrl;
            this._currentAudioPlaying = true;
            this._dispatchState();

            const tryPlay = () => el.play();
            tryPlay().catch(async (err) => {
                // iOS 未解锁 → 现场尝试解锁后重播一次
                if (err && (err.name === 'NotAllowedError' || /gesture|allowed/i.test(err.message || ''))) {
                    console.warn('[TTS] 播放被拦截，尝试现场解锁…');
                    const ok = await this.unlockAudio();
                    if (ok) {
                        el.src = audioUrl;
                        tryPlay().then(resolve).catch((e2) => {
                            this._currentAudioPlaying = false;
                            this._dispatchState();
                            reject(new Error('音频被浏览器拦截：请先点击页面任意位置一次再使用语音'));
                        });
                        return;
                    }
                    this._currentAudioPlaying = false;
                    this._dispatchState();
                    reject(new Error('音频被浏览器拦截：请先点击页面任意位置一次再使用语音'));
                    return;
                }
                this._currentAudioPlaying = false;
                this._dispatchState();
                reject(err);
            });
        });
    },

    pause: function() {
        if (!this._currentAudioPlaying) return;
        try { this._getAudioEl().pause(); } catch (_) {}
        this.isPaused = true;
        this._dispatchState();
    },

    resume: function() {
        if (!this._currentAudioPlaying || !this.isPaused) return;
        this._getAudioEl().play().catch(function() {});
        this.isPaused = false;
        this._dispatchState();
    },

    togglePause: function() {
        if (!this._currentAudioPlaying) return null;
        if (this.isPaused) { this.resume(); return false; }
        this.pause();
        return true;
    },

    getPlayState: function() {
        return {
            currentPlayKey: this.currentPlayKey,
            isPlaying: !!this._currentAudioPlaying,
            isPaused: this.isPaused
        };
    },

    stop: function() {
        try { const el = this._getAudioEl(); el.pause(); } catch (_) {}
        this._currentAudioPlaying = false;
        this.currentPlayKey = null;
        this.isPaused = false;
        this.playQueue = [];
        this.isPlaying = false;
        this._dispatchState();
    },

    synthesizeAndPlay: async function(text, voiceId, language = 'auto', options = {}) {
        try {
            const audioUrl = await this.synthesize(text, voiceId, language, options);
            await this.play(audioUrl, options.playKey);
        } catch (err) {
            console.error('[TTS] 播放失败:', err);
            throw err;
        }
    },

    _processQueue: function() {
        if (this.isPlaying || this.playQueue.length === 0) return;
        const item = this.playQueue.shift();
        this.isPlaying = true;
        const self = this;
        const opts = item.options || (item.forUser ? { forUser: true } : {});
        this.synthesizeAndPlay(item.text, item.voiceId, item.language, opts)
            .catch(err => console.error('[TTS] 队列播放失败:', err))
            .finally(() => { self.isPlaying = false; self._processQueue(); });
    },

    synthesizeAndPlayQueued: function(text, voiceId, language = 'auto', options = {}) {
        const forUser = !!options.forUser;
        if (forUser ? !this.isUserConfigured() : !this.isConfigured()) return;
        const cleanText = this.cleanText(text);
        if (!cleanText) return;

        const item = { text, voiceId, language: language || 'auto', forUser, options };
        if (this.isPlaying) { this.playQueue.push(item); return; }
        this.isPlaying = true;
        const self = this;
        this.synthesizeAndPlay(text, voiceId, language, options)
            .catch(err => console.error('[TTS] 队列首条播放失败:', err))
            .finally(() => { self.isPlaying = false; self._processQueue(); });
    },

    cleanText: function(text) {
        if (!text) return '';
        let cleaned = text.replace(/\[.*?\]/g, '');
        cleaned = cleaned.replace(/[\(（].*?[\)）]/g, '');
        cleaned = cleaned.replace(/「.*?」/g, '');
        return cleaned.trim();
    },

    hexToBlob: function(hex, mimeType = 'audio/mpeg') {
        try {
            hex = hex.replace(/\s/g, '');
            const byteArray = new Uint8Array(hex.length / 2);
            for (let i = 0; i < hex.length; i += 2) {
                byteArray[i / 2] = parseInt(hex.substr(i, 2), 16);
            }
            return new Blob([byteArray], { type: mimeType });
        } catch (err) {
            console.error('[TTS] Hex 转换失败:', err);
            throw new Error('音频数据转换失败');
        }
    },

    base64ToBlob: function(base64, mimeType = 'audio/mpeg') {
        try {
            const byteCharacters = atob(base64);
            const byteNumbers = new Array(byteCharacters.length);
            for (let i = 0; i < byteCharacters.length; i++) byteNumbers[i] = byteCharacters.charCodeAt(i);
            return new Blob([new Uint8Array(byteNumbers)], { type: mimeType });
        } catch (err) {
            console.error('[TTS] Base64 转换失败:', err);
            throw new Error('音频数据转换失败');
        }
    },

    download: async function(text, voiceId, language, options = {}) {
        try {
            const audioUrl = await this.synthesize(text, voiceId, language, options);
            const resp = await fetch(audioUrl);
            const blob = await resp.blob();
            const now = new Date();
            const ts = now.getFullYear().toString() +
                String(now.getMonth() + 1).padStart(2, '0') +
                String(now.getDate()).padStart(2, '0') + '_' +
                String(now.getHours()).padStart(2, '0') +
                String(now.getMinutes()).padStart(2, '0') +
                String(now.getSeconds()).padStart(2, '0');
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = '语音_' + ts + '.mp3';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(a.href);
            return true;
        } catch (err) {
            console.error('[TTS] 下载失败:', err);
            throw err;
        }
    },

    clearCache: function() {
        for (const url of this.audioCache.values()) URL.revokeObjectURL(url);
        this.audioCache.clear();
        console.log('[TTS] 缓存已清空');
    }
};

window.MinimaxTTSService = MinimaxTTSService;

if (typeof window !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => { MinimaxTTSService.init(); });
    } else {
        MinimaxTTSService.init();
    }
}
