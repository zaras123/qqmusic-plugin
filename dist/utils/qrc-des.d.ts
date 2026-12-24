/** DES 方法：Encode 加密，Decode 解密 */
export declare const DesType: {
    Encode: number;
    Decode: number;
};
/**
 * 进行des加密/解密，内容存回src
 * @param src 原始数据
 * @param key 密码
 * @param type 加密、解密
 */
export declare function des(src: any, key: any, type: any): void;
