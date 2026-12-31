/**
 * The interpreter behind `defineTree` and `defineResourceTree`: builds and
 * checks a level tree at module load, throwing `DerivationError`. Not a
 * published subpath.
 *
 * @module internal/tree
 */
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import type * as Schema from "effect/Schema";
import { DerivationError } from "./derivationError.ts";
import type { DbColumn } from "../Annotation.ts";

/**
 * How a level stores its columns. `"plain"` (the default): one version table
 * carrying every level column. `"fact-scoped"`: an `(id, version)` spine plus
 * one fact table per level column, where a fact's absence at a version is its
 * `NULL` (website's 6NF `manifestation_version` pilot).
 */
export type LevelKind = "plain" | "fact-scoped";

/**
 * A leaf's **keyed fact level**: columns held once per `(id, version, key)`
 * rather than once per version, such as a localised leaf's translated
 * columns keyed by locale tag. `name` names the key column and the level (a
 * `${leaf}_${name}` table); `columns` are `dbColumn`-annotated fields, kept
 * out of the leaf's own (shared) columns.
 */
export interface KeyedSpec {
  /** The key column's name and the level's table suffix (`locale`, say). */
  readonly name: string;
  /** The keyed columns: `dbColumn`-annotated fields, one value per key. */
  readonly columns: Schema.Struct.Fields;
}

/**
 * One level's declaration, generic in the names its `parent` may take and in
 * the leaf payload.
 */
export interface LevelSpec<Parent extends string = string, Leaf = unknown> {
  /**
   * The parent level, or several (a type with several supertypes, so the
   * levels form a DAG). Absent: a child of the root (a branch root). Several
   * parents must share one branch root, and none may be an ancestor of
   * another.
   */
  readonly parent?: Parent | readonly [Parent, ...Array<Parent>];
  /** How the level stores its columns; `"plain"` when absent. */
  readonly kind?: LevelKind;
  /**
   * Level columns: `dbColumn`-annotated fields on this level's version table,
   * contributed to every descendant's view. Every field must carry a
   * `dbColumn` annotation.
   */
  readonly columns?: Schema.Struct.Fields;
  /**
   * The leaf payload. Present: a concrete leaf; absent: a marker level. A
   * level with children may carry one too: its name then joins its own
   * subtree leaves, so a node can be of it and later refined to a descendant
   * leaf.
   */
  readonly leaf?: Leaf;
  /** A leaf's keyed fact level (see {@link KeyedSpec}); a marker can't carry one. */
  readonly keyed?: KeyedSpec;
}

/**
 * The constraint a tree declaration `S` is checked against: every entry is a
 * {@link LevelSpec} whose `parent` names **another** level of `S`, plus the
 * consumer's extension record `Ext` (pulpit's `owned` / `pageable` flags, say),
 * whose names the library never learns. A parent naming no level, or the level
 * itself, is a type error at the declaration.
 */
export type CheckedTreeSpec<S, Leaf, Ext> = {
  readonly [K in keyof S]: LevelSpec<Exclude<keyof S & string, K>, Leaf> & Ext;
};

/** Every level name a tree declaration `S` declares (a `Tree` reads its own). */
export type LevelName<S> = keyof S & string;

/** The names of the leaf levels of declaration `S`: the discriminator values. */
export type LeafName<S> = {
  readonly [K in keyof S]: S[K] extends { readonly leaf: infer L }
    ? [Exclude<L, undefined>] extends [never]
      ? never
      : K
    : never;
}[keyof S] &
  string;

/** The names of the marker (non-leaf) levels of declaration `S`. */
export type MarkerName<S> = Exclude<LevelName<S>, LeafName<S>>;

/** Everything derived about one level of a tree. */
export interface TreeLevel<S> {
  /** The level's name (a leaf's discriminator value). */
  readonly name: LevelName<S>;
  /** The declaration entry, extension flags included. */
  readonly entry: S[LevelName<S>];
  /**
   * The first declared parent; `Option.none()` for a branch root. A level
   * with several parents lists them all in {@link TreeLevel.parents}.
   */
  readonly parent: Option.Option<LevelName<S>>;
  /** Every parent, in declaration order; empty for a branch root. */
  readonly parents: ReadonlyArray<LevelName<S>>;
  /** The level kind, `"plain"` when the entry names none. */
  readonly kind: LevelKind;
  /** Whether the level is a concrete leaf (it may still have children). */
  readonly isLeaf: boolean;
  /**
   * Every ancestor, the level itself excluded, each after all of its own
   * ancestors: each parent's ancestors then the parent, in parent declaration
   * order, keeping an ancestor two parents share once.
   */
  readonly ancestors: ReadonlyArray<LevelName<S>>;
  /** The direct children, in declaration order. */
  readonly children: ReadonlyArray<LevelName<S>>;
  /** Every descendant, in declaration order, the level itself excluded. */
  readonly descendants: ReadonlyArray<LevelName<S>>;
  /**
   * The leaves of the level's subtree in declaration order, the level itself
   * included when it is a leaf: the value set of its discriminator CHECK.
   */
  readonly subtreeLeaves: ReadonlyArray<LeafName<S>>;
  /**
   * The branch root the level belongs to (itself for a branch root); every
   * parent of a level shares it.
   */
  readonly branch: LevelName<S>;
  /** The level columns' db-column metadata, keyed by field, in order. */
  readonly levelColumns: Readonly<Record<string, DbColumn>>;
  /** A leaf's own domain columns, keyed by field, in order; empty for a marker. */
  readonly leafColumns: Readonly<Record<string, DbColumn>>;
  /** A leaf's keyed fact level: its key name and columns; none for most leaves. */
  readonly keyed: Option.Option<{
    readonly name: string;
    readonly columns: Readonly<Record<string, DbColumn>>;
  }>;
}

/**
 * The type-level column metadata of one level: its level columns' and its
 * leaf's `DbColumn` maps, recovered from the declaration's phantoms. What a
 * table derivation reads to type the tables it builds.
 */
export interface LevelColumnsMeta {
  readonly level: object;
  readonly leaf: object;
}

/** The default column metadata of a declaration `S`: untyped maps per level. */
export type AnyTreeColumnsMeta<S> = { readonly [K in keyof S]: LevelColumnsMeta };

declare const TreeColumnsTypeId: unique symbol;

/**
 * A checked tree: the declaration plus every level's derived facts. `M` is a
 * type-only phantom (never present at runtime) carrying each level's typed
 * column metadata, so the table derivation types every table it builds.
 */
export interface Tree<S, M = AnyTreeColumnsMeta<S>> {
  /** Type-only: each level's typed column metadata. */
  readonly [TreeColumnsTypeId]?: M;
  /** The declaration exactly as written, for type-level consumers. */
  readonly spec: S;
  /** Every level name, in declaration order. */
  readonly names: ReadonlyArray<LevelName<S>>;
  /** Every level, in declaration order. */
  readonly levels: ReadonlyArray<TreeLevel<S>>;
  /** The leaf names, in declaration order. */
  readonly leaves: ReadonlyArray<LeafName<S>>;
  /** The branch roots (children of the root), in declaration order. */
  readonly branchRoots: ReadonlyArray<LevelName<S>>;
  /** Look a level up by name. */
  readonly level: (name: LevelName<S>) => TreeLevel<S>;
}

/**
 * How an entry reads its columns: `levelColumns` maps a level's `columns`
 * fields to their db-column metadata (dropping unannotated fields), and
 * `leafColumns` does the same for a leaf payload, throwing
 * {@link DerivationError} for a payload that doesn't fit its level (a resource
 * whose `type` isn't the level's name).
 */
export interface TreeReader<Leaf> {
  readonly levelColumns: (fields: Schema.Struct.Fields) => Readonly<Record<string, DbColumn>>;
  readonly leafColumns: (leaf: Leaf, name: string) => Readonly<Record<string, DbColumn>>;
}

/**
 * Names no level column or leaf column may take: the chain's own columns, which
 * the derived tables and views project from the root and from every level.
 */
const RESERVED_COLUMN_NAMES: ReadonlyArray<string> = ["id", "version", "action", "type"];

/** Throw the tree's {@link DerivationError}. */
export const treeError = (message: string): never => {
  throw new DerivationError({ message: `defineTree: ${message}` });
};

/** Throw for a level whose `parent` names no level of the tree. */
const unknownParent = (name: string, parent: string): never =>
  treeError(`level "${name}" names parent "${parent}", which is not a level of this tree`);

/** A canonical array index, which a JS object would reorder ahead of declaration order. */
const isArrayIndex = (name: string): boolean => /^(?:0|[1-9]\d*)$/.test(name);

/** One column a level contributes to every root-to-leaf path through it. */
interface PathColumn {
  readonly level: string;
  readonly key: string;
  readonly column: string;
}

/** The first column on a path whose key or column name an earlier one took. */
const firstClash = (
  path: ReadonlyArray<PathColumn>,
): Option.Option<readonly [PathColumn, PathColumn]> =>
  Array.findFirst(
    Array.map(path, (later, index) =>
      Option.map(
        Array.findFirst(
          Array.take(path, index),
          (earlier) => earlier.key === later.key || earlier.column === later.column,
        ),
        (earlier) => [earlier, later] as const,
      ),
    ),
    Option.isSome,
  ).pipe(Option.flatten);

/**
 * Check a tree declaration and derive every level's facts. Throws
 * {@link DerivationError} at module load for an empty tree, a level name a JS
 * object would reorder (an array index) or that is empty, a parent naming no
 * level, a parent named twice, a parent already an ancestor of another parent,
 * parents under different branch roots, a parent cycle, a marker with no leaf
 * below it,
 * a level column without a `dbColumn` annotation, a column taking a reserved
 * name (`id`, `version`, `action`, `type`), or two columns on one root-to-leaf
 * path sharing a field key or a column name. The entries' own payload checks
 * come from `reader`.
 */
export const buildTree = <
  S extends Readonly<Record<string, LevelSpec<string, Leaf>>>,
  Leaf,
  M = AnyTreeColumnsMeta<S>,
>(
  spec: S,
  reader: TreeReader<Leaf>,
): Tree<S, M> => {
  const names: ReadonlyArray<LevelName<S>> = Record.keys(spec);
  if (!Array.isReadonlyArrayNonEmpty(names)) treeError("a tree needs at least one level");
  Array.forEach(names, (name) => {
    if (name === "" || isArrayIndex(name)) {
      treeError(
        `level name "${name}" is not allowed: an empty name or an array index would not keep declaration order`,
      );
    }
  });

  const has = (name: string): name is LevelName<S> => Record.has(spec, name);
  const entryOf = (name: LevelName<S>): S[LevelName<S>] => spec[name];
  const parentsOf = (name: LevelName<S>): ReadonlyArray<LevelName<S>> => {
    const declared = entryOf(name).parent;
    const parents: ReadonlyArray<string> = declared === undefined ? [] : Array.ensure(declared);
    return Array.map(parents, (parent, index) => {
      if (!has(parent)) return unknownParent(name, parent);
      if (Array.contains(Array.take(parents, index), parent)) {
        return treeError(`level "${name}" names parent "${parent}" twice`);
      }
      return parent;
    });
  };
  const leafOf = (name: LevelName<S>): Option.Option<Leaf> =>
    Option.fromUndefinedOr(entryOf(name).leaf);
  const isLeafName = (name: LevelName<S>): name is LeafName<S> => Option.isSome(leafOf(name));

  // Each parent's ancestors then the parent, deduplicated keeping the first
  // occurrence, so every ancestor follows its own; `trail` is the chain walked
  // so far, so a parent already on it closes a cycle.
  const ancestorsOf = (
    name: LevelName<S>,
    trail: ReadonlyArray<LevelName<S>>,
  ): ReadonlyArray<LevelName<S>> =>
    Array.dedupe(
      Array.flatMap(parentsOf(name), (parent) =>
        Array.contains(trail, parent)
          ? treeError(
              `the parents form a cycle: ${[...Array.dropWhile(trail, (step) => step !== parent), parent].join(" → ")}`,
            )
          : [...ancestorsOf(parent, [...trail, parent]), parent],
      ),
    );
  const ancestorsFor = (name: LevelName<S>): ReadonlyArray<LevelName<S>> =>
    ancestorsOf(name, [name]);
  const branchOf = (name: LevelName<S>): LevelName<S> =>
    Option.getOrElse(Array.head(ancestorsFor(name)), () => name);

  Array.forEach(names, (name) => {
    const parents = parentsOf(name);
    if (parents.length < 2) return;
    Array.forEach(parents, (parent) =>
      Option.map(
        Array.findFirst(parents, (other) => Array.contains(ancestorsFor(other), parent)),
        (other) =>
          treeError(
            `level "${name}" names parent "${parent}", which is already an ancestor of its parent "${other}"`,
          ),
      ),
    );
    const branches = Array.dedupe(Array.map(parents, branchOf));
    if (branches.length > 1) {
      treeError(
        `level "${name}"'s parents (${parents.join(", ")}) lie under different branch roots (${branches.join(", ")}); several parents must share one branch root`,
      );
    }
  });

  const leaves = Array.filter(names, isLeafName);
  const childrenOf = (name: LevelName<S>): ReadonlyArray<LevelName<S>> =>
    Array.filter(names, (candidate) => Array.contains(parentsOf(candidate), name));
  const descendantsOf = (name: LevelName<S>): ReadonlyArray<LevelName<S>> =>
    Array.filter(names, (candidate) => Array.contains(ancestorsFor(candidate), name));
  const subtreeLeavesOf = (name: LevelName<S>): ReadonlyArray<LeafName<S>> =>
    Array.filter(leaves, (leaf) => leaf === name || Array.contains(ancestorsFor(leaf), name));

  Array.forEach(names, (name) => {
    if (!isLeafName(name) && !Array.isReadonlyArrayNonEmpty(subtreeLeavesOf(name))) {
      treeError(
        `marker level "${name}" has no leaf below it, so its discriminator CHECK would admit nothing`,
      );
    }
  });

  const levelColumnsOf = (name: LevelName<S>): Readonly<Record<string, DbColumn>> => {
    const fields = entryOf(name).columns ?? {};
    const columns = reader.levelColumns(fields);
    const bare = Array.filter(Record.keys(fields), (key) => !Record.has(columns, key));
    return Array.isReadonlyArrayNonEmpty(bare)
      ? treeError(
          `level "${name}" declares level columns with no dbColumn annotation (${bare.join(", ")}); a level column must back a database column`,
        )
      : columns;
  };
  const leafColumnsOf = (name: LevelName<S>): Readonly<Record<string, DbColumn>> =>
    Option.match(leafOf(name), {
      onNone: () => ({}),
      onSome: (leaf) => reader.leafColumns(leaf, name),
    });
  const keyedOf = (name: LevelName<S>) =>
    Option.map(Option.fromUndefinedOr(entryOf(name).keyed), (keyed) => {
      if (!isLeafName(name)) {
        treeError(`marker level "${name}" declares a keyed level; only a leaf can carry one`);
      }
      if (keyed.name === "") treeError(`leaf "${name}" declares a keyed level with an empty name`);
      const columns = reader.levelColumns(keyed.columns);
      const bare = Array.filter(Record.keys(keyed.columns), (key) => !Record.has(columns, key));
      if (Array.isReadonlyArrayNonEmpty(bare)) {
        treeError(
          `leaf "${name}" declares keyed columns with no dbColumn annotation (${bare.join(", ")})`,
        );
      }
      if (!Array.isReadonlyArrayNonEmpty(Record.keys(columns))) {
        treeError(`leaf "${name}"'s keyed level "${keyed.name}" declares no columns`);
      }
      return { name: keyed.name, columns };
    });
  const ownColumnsFor = (name: LevelName<S>) => {
    const levelColumns = levelColumnsOf(name);
    const leafColumns = leafColumnsOf(name);
    const keyed = keyedOf(name);
    const toPath = (columns: Readonly<Record<string, DbColumn>>): ReadonlyArray<PathColumn> =>
      Array.map(Record.toEntries(columns), ([key, meta]) => ({
        level: name,
        key,
        column: meta.column,
      }));
    // A keyed level's key column and its columns reach the keyed views, so
    // they share the path's namespace.
    const path: ReadonlyArray<PathColumn> = [
      ...toPath(levelColumns),
      ...toPath(leafColumns),
      ...Option.match(keyed, {
        onNone: (): ReadonlyArray<PathColumn> => [],
        onSome: ({ name: key, columns }) => [{ level: name, key, column: key }, ...toPath(columns)],
      }),
    ];
    Array.forEach(path, ({ key, column }) => {
      if (
        Array.contains(RESERVED_COLUMN_NAMES, key) ||
        Array.contains(RESERVED_COLUMN_NAMES, column)
      ) {
        treeError(
          `level "${name}" declares "${key}" (column "${column}"), but ${RESERVED_COLUMN_NAMES.join(", ")} are reserved for the chain`,
        );
      }
    });
    return { levelColumns, leafColumns, keyed, path };
  };
  // Read and check every level's own columns once, in declaration order,
  // before any path is compared.
  const ownColumns = Array.map(names, (name) => ({ name, ...ownColumnsFor(name) }));
  const ownOf = (name: LevelName<S>) =>
    Option.getOrElse(
      Array.findFirst(ownColumns, (own) => own.name === name),
      () => ({ name, levelColumns: {}, leafColumns: {}, keyed: Option.none(), path: [] }),
    );

  // Every view joins a leaf's whole root-to-leaf path, so a key or column name
  // may appear once per path; siblings may reuse one.
  Array.forEach(leaves, (leaf) => {
    const path = Array.flatMap([...ancestorsFor(leaf), leaf], (name) => ownOf(name).path);
    Option.map(firstClash(path), ([earlier, later]) =>
      treeError(
        `"${later.key}" (column "${later.column}") on level "${later.level}" collides with "${earlier.key}" (column "${earlier.column}") on level "${earlier.level}"; both reach leaf "${leaf}"`,
      ),
    );
  });

  const levels = Array.map(names, (name): TreeLevel<S> => ({
    name,
    entry: entryOf(name),
    parent: Array.head(parentsOf(name)),
    parents: parentsOf(name),
    kind: entryOf(name).kind ?? "plain",
    isLeaf: isLeafName(name),
    ancestors: ancestorsFor(name),
    children: childrenOf(name),
    descendants: descendantsOf(name),
    subtreeLeaves: subtreeLeavesOf(name),
    branch: branchOf(name),
    levelColumns: ownOf(name).levelColumns,
    leafColumns: ownOf(name).leafColumns,
    keyed: ownOf(name).keyed,
  }));
  return {
    spec,
    names,
    levels,
    leaves,
    branchRoots: Array.filter(names, (name) => Array.isReadonlyArrayEmpty(parentsOf(name))),
    level: (name) =>
      Option.getOrElse(
        Array.findFirst(levels, (level) => level.name === name),
        () => treeError(`"${name}" is not a level of this tree`),
      ),
  };
};
