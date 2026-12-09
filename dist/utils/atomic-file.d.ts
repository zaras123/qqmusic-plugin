/** Replace only after a complete, flushed write. Failed writes leave the old file intact. */
export declare function writeFileAtomic(file: string, content: string): void;
