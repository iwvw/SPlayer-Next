import { callKugou } from "@main/apis/kugou";
import { callNetease } from "@main/apis/netease";
import { callQQMusic } from "@main/apis/qqmusic";
import type { Track } from "@shared/types/player";
import type { Platform } from "@shared/types/platform";
import type { NeteaseSong } from "@shared/types/platform/netease";
import type { QMSong } from "@shared/types/platform/qqmusic";
import type { KGSong } from "@shared/types/platform/kugou";
import { kugouToTrack, neteaseToTrack, qqMusicToTrack } from "./onlineSearch";

const SONG_DETAIL_BATCH = 500;

export interface PlaylistSummary {
  id: string;
  name: string;
  cover?: string;
  trackCount: number;
  creator?: string;
}

export interface PlaylistTracks {
  name?: string;
  cover?: string;
  tracks: Track[];
}

const listNeteasePlaylists = async (): Promise<PlaylistSummary[]> => {
  const account = await callNetease("user_account");
  const uid = account.body?.profile?.userId ?? account.body?.account?.id;
  if (!uid) throw new Error("网易云未登录，请先在桌面端登录账号");
  const { body } = await callNetease("user_playlist", { uid, limit: 1000, offset: 0 });
  const list = (body?.playlist ?? []) as Array<Record<string, any>>;
  return list.map((item) => ({
    id: String(item.id),
    name: String(item.name ?? ""),
    cover: item.coverImgUrl as string | undefined,
    trackCount: Number(item.trackCount ?? 0),
    creator: item.creator?.nickname as string | undefined,
  }));
};

export const listPlaylists = async (platform: Platform): Promise<PlaylistSummary[]> => {
  if (platform === "netease") return listNeteasePlaylists();
  throw new Error(`${platform} 暂不支持列出账号歌单`);
};

const fetchNeteasePlaylist = async (id: string): Promise<PlaylistTracks> => {
  const { body } = await callNetease("playlist_detail", { id });
  const raw = body?.playlist as Record<string, any> | undefined;
  if (!raw) throw new Error("歌单不存在");

  const tracks: Track[] = ((raw.tracks ?? []) as NeteaseSong[]).map(neteaseToTrack);
  const have = new Set(tracks.map((track) => Number(track.id)));
  const missing = ((raw.trackIds ?? []) as Array<{ id: number }>)
    .map((item) => item.id)
    .filter((trackId) => !have.has(trackId));

  for (let i = 0; i < missing.length; i += SONG_DETAIL_BATCH) {
    const chunk = missing.slice(i, i + SONG_DETAIL_BATCH);
    const detail = await callNetease("song_detail", { ids: chunk.join(",") });
    const songs = (detail.body?.songs ?? []) as NeteaseSong[];
    tracks.push(...songs.map(neteaseToTrack));
  }

  return { name: raw.name as string | undefined, cover: raw.coverImgUrl as string | undefined, tracks };
};

export const fetchPlaylistTracks = async (platform: Platform, id: string): Promise<PlaylistTracks> => {
  if (platform === "netease") return fetchNeteasePlaylist(id);

  if (platform === "qqmusic") {
    const body = (await callQQMusic("song_list", { id })) as {
      code?: number;
      message?: string;
      name?: string;
      cover?: string;
      songs?: QMSong[];
    };
    if (body.code !== 200) throw new Error(body.message ?? "QQ 音乐歌单请求失败");
    return { name: body.name, cover: body.cover, tracks: (body.songs ?? []).map(qqMusicToTrack) };
  }

  if (platform === "kugou") {
    const body = (await callKugou("playlist", { id })) as {
      code?: number;
      message?: string;
      name?: string;
      cover?: string;
      songs?: KGSong[];
    };
    if (body.code !== 200) throw new Error(body.message ?? "酷狗歌单请求失败");
    return { name: body.name, cover: body.cover, tracks: (body.songs ?? []).map(kugouToTrack) };
  }

  throw new Error(`${platform} 不支持`);
};
