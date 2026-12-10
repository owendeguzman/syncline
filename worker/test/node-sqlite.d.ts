// The Worker's typecheck has no Node types (it runs on workerd). Tests run in Node, and fake-sql.ts
// only needs this much of node:sqlite.
declare module "node:sqlite" {
  interface StatementSync {
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  }
  export class DatabaseSync {
    constructor(path: string);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
  }
}
