/**
 * 点歌会话（优先 Redis，回退内存）
 *
 * 两级存储，解决千人群里「谁后点歌谁顶掉别人的列表」的问题：
 *  - 群级  scope        ：群里最近一份列表，作为兜底（没自己点过歌的人也能 #听序号）
 *  - 用户级 scope+user  ：每人各自最近一份，读取时优先取自己的
 *
 * setSession 会自动按 session.user_id 同步写一份用户级，各调用方无需改动；
 * 读取统一走 pickSession(scope, userId, has)。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
export declare const sessionNamespace: AsyncLocalStorage<unknown>;
export declare function getSession(scope: any): Promise<any>;
/** 取某人自己的会话（千人群里各点各的歌，互不干扰） */
export declare function getUserSession(scope: any, userId: any): Promise<any>;
export declare function setSession(scope: any, session: any, ttlSec?: number): Promise<any>;
/**
 * 取「与我相关」的会话：自己的优先，自己没有才退回群里最近一份。
 * @param {*} scope  群号（私聊为 QQ 号）
 * @param {*} userId 发送者
 * @param {(s: object|null) => any} has 会话是否可用，如 s => s?.data?.length
 * @returns {Promise<{ session: object|null, fallback: boolean }>} fallback=用的是别人的列表
 */
export declare function pickSession(scope: any, userId: any, has?: (s: any) => any): Promise<{
    session: any;
    fallback: boolean;
}>;
