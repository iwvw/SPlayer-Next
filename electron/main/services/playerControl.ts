/**
 * 播放控制聚合入口
 *
 * 把"外部来源"（系统媒体、HTTP/WS 外部 API、插件）发起的播放控制
 * 播放、暂停和定位交由主窗口执行，状态和音量直接读写引擎
 */

import { randomUUID } from "node:crypto";
import { getMainWindow } from "@main/window";
import { queueQuerySchema } from "@main/services/music";
import { getPlayer } from "@main/services/engine";
import { sendToMain } from "@main/utils/broadcast";
import { toMs } from "@main/utils/time";
import type {
  ShuffleMode,
  RepeatMode,
  Track,
  PlayerState,
  PlayerEvent,
} from "@shared/types/player";
import type {
  PlaybackStatusSnapshot,
  PlaybackQueueOptions,
  PlaybackQueueSnapshot,
  PlaybackLikedSnapshot,
} from "@shared/types/music";
import { getTrayPlayMode } from "@main/services/tray";

let currentIndex = -1;

/**
 * 等待主窗口完成队列查询或定位，超时后释放本次监听器
 * @param event - 含有唯一请求标识的播放操作
 * @param channel - 本次操作的响应通道
 * @param timeout - 最长等待时间（毫秒）
 * @returns 渲染层操作结果
 */
const requestPlayback = <T>(event: PlayerEvent, channel: string, timeout: number): Promise<T> => {
  const window = getMainWindow();
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
    return Promise.reject(new Error("Playback window is unavailable"));
  }
  const ipc = window.webContents.ipc;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ipc.removeListener(channel, receive);
      reject(new Error("Playback request timed out"));
    }, timeout);
    /**
     * 释放计时器并返回本次请求的结果
     * @param _event - 主窗口的 IPC 事件
     * @param result - 播放操作结果
     */
    const receive = (_event: Electron.IpcMainEvent, result: T): void => {
      clearTimeout(timer);
      resolve(result);
    };
    ipc.once(channel, receive);
    window.webContents.send("player:event", event);
  });
};

/**
 * 读取主窗口的队列分页
 * @param options - 队列偏移与返回条数
 * @returns 当前队列快照
 */
const getQueue = async (options: PlaybackQueueOptions = {}): Promise<PlaybackQueueSnapshot> => {
  const query = queueQuerySchema.parse(options);
  const requestId = randomUUID();
  return requestPlayback(
    { type: "getQueue", data: { requestId, ...query } },
    `player:queue-response:${requestId}`,
    5000,
  );
};

/**
 * 读取主窗口的本地喜欢歌曲分页
 * @param options - 偏移与返回条数
 * @returns 喜欢歌曲快照
 */
const getLikedTracks = async (
  options: PlaybackQueueOptions = {},
): Promise<PlaybackLikedSnapshot> => {
  const query = queueQuerySchema.parse(options);
  const requestId = randomUUID();
  return requestPlayback(
    { type: "getLikedTracks", data: { requestId, ...query } },
    `player:liked-response:${requestId}`,
    5000,
  );
};

/**
 * 外部定位与进度条共用换源流程，完成后回传实际结果
 * @param positionMs - 目标位置（毫秒）
 */
const seek = async (positionMs: number): Promise<void> => {
  const requestId = randomUUID();
  const success = await requestPlayback<boolean>(
    { type: "seekTo", data: { position: positionMs, requestId } },
    `player:seek-response:${requestId}`,
    60000,
  );
  if (!success) throw new Error("Playback seek failed");
};

export const playerControl = {
  getQueue,
  getLikedTracks,
  /**
   * 保存主窗口同步的队列索引，供各外部入口共用
   * @param index - 当前队列索引，无当前队列项时为 -1
   */
  syncQueueIndex: (index: number): void => {
    currentIndex = index;
  },
  /**
   * 读取播放状态并统一时间单位为毫秒
   * @returns 播放状态、当前队列索引、音量与播放模式
   */
  getStatus: (): PlaybackStatusSnapshot => {
    const status = getPlayer().getStatus();
    return {
      state: status.state as PlayerState,
      positionMs: toMs(status.position),
      durationMs: toMs(status.duration),
      volume: status.volume,
      isFinished: status.isFinished,
      currentIndex,
      ...getTrayPlayMode(),
    };
  },
  /** 保持外部播放请求与界面播放请求使用相同的恢复流程 */
  play: (): void => sendToMain("player:event", { type: "play" }),
  /** 在恢复期间记录外部暂停意图 */
  pause: (): void => sendToMain("player:event", { type: "pause" }),
  /** 作废恢复中或正在加载的播放操作 */
  stop: (): void => sendToMain("player:event", { type: "stop" }),
  next: (): void => sendToMain("player:event", { type: "next" }),
  prev: (): void => sendToMain("player:event", { type: "prev" }),
  /**
   * 跳到队列指定位置并播放
   *
   * 复用渲染层的 playAtIndex，与队列面板点击同一路径，不改变队列内容。
   * @param index - 队列位置
   */
  playAt: (index: number): void => sendToMain("player:event", { type: "playAt", data: { index } }),
  toggleLike: (): void => sendToMain("player:event", { type: "toggleLike" }),
  setShuffle: (mode: ShuffleMode): void =>
    sendToMain("player:event", { type: "setShuffle", data: { mode } }),
  setRepeat: (mode: RepeatMode): void =>
    sendToMain("player:event", { type: "setRepeat", data: { mode } }),
  playTrack: (track: Track): void =>
    sendToMain("player:event", { type: "playTrack", data: { track } }),
  /**
   * 用给定曲目替换整个队列并从第一首开始播放
   *
   * 供外部 API 实现「按专辑/歌手播放」这类歌单切换。
   * @param tracks - 新的队列内容
   */
  playQueue: (tracks: Track[]): void =>
    sendToMain("player:event", { type: "playQueue", data: { tracks } }),
  addToQueue: (tracks: Track[], position: "next" | "end"): void =>
    sendToMain("player:event", { type: "addToQueue", data: { tracks, position } }),
  removeFromQueue: (index: number): void =>
    sendToMain("player:event", { type: "removeFromQueue", data: { index } }),
  moveInQueue: (fromIndex: number, toIndex: number): void =>
    sendToMain("player:event", { type: "moveInQueue", data: { fromIndex, toIndex } }),
  seek,
  setVolume: (volume: number): void => getPlayer().setVolume(volume),
  /** 当前播放进度（毫秒） */
  getPosition: (): number => toMs(getPlayer().getPosition()),
};
