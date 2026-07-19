/**
 * Minimal type declarations for the untyped CommonJS Roon SDK packages.
 * Typed only as far as we use them; the SDK source itself
 * (lib.js in each node-roon-api package) is the reference.
 */

declare module 'node-roon-api' {
  interface RoonExtensionOptions {
    extension_id: string;
    display_name: string;
    display_version: string;
    publisher: string;
    email: string;
    website?: string;
    log_level?: 'all' | 'none' | string;
    core_paired?: (core: RoonCore) => void;
    core_unpaired?: (core: RoonCore) => void;
    set_persisted_state?: (state: unknown) => void;
    get_persisted_state?: () => unknown;
  }

  export interface RoonCore {
    core_id: string;
    display_name: string;
    display_version: string;
    services: Record<string, unknown>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
  }

  export default class RoonApi {
    constructor(opts: RoonExtensionOptions);
    init_services(services: {
      required_services?: unknown[];
      optional_services?: unknown[];
      provided_services?: unknown[];
    }): void;
    start_discovery(): void;
    stop_discovery(): void;
    ws_connect(opts: {
      host: string;
      port: number;
      onclose?: () => void;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      onerror?: (moo: any) => void;
    }): unknown;
    save_config(key: string, value: unknown): void;
    load_config(key: string): unknown;
  }
}

declare module 'node-roon-api-transport' {
  import type { RoonCore } from 'node-roon-api';

  export interface RoonZone {
    zone_id: string;
    display_name: string;
    state: 'playing' | 'paused' | 'loading' | 'stopped';
    outputs: { output_id: string; display_name: string }[];
    now_playing?: {
      seek_position?: number;
      length?: number;
      image_key?: string;
      one_line: { line1: string };
      two_line: { line1: string; line2?: string };
      three_line: { line1: string; line2?: string; line3?: string };
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
  }

  type ResultCb = (error: string | false) => void;

  export default class RoonApiTransport {
    constructor(core: RoonCore);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    get_zones(cb: (error: string | false, body: { zones: RoonZone[] }) => void): void;
    control(
      zone: RoonZone | string,
      control: 'play' | 'pause' | 'playpause' | 'stop' | 'previous' | 'next',
      cb?: ResultCb,
    ): void;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    subscribe_zones(cb: (response: string, msg: any) => void): void;
    zone_by_zone_id(zone_id: string): RoonZone | null;
  }
}

declare module 'node-roon-api-browse' {
  import type { RoonCore } from 'node-roon-api';

  export interface BrowseItem {
    title: string;
    subtitle?: string;
    image_key?: string;
    item_key?: string;
    hint?: string | null;
    input_prompt?: { prompt: string; action: string; value?: string; is_password?: boolean };
  }

  export interface BrowseList {
    title: string;
    count: number;
    level: number;
    subtitle?: string;
  }

  export interface BrowseResult {
    action: string;
    list?: BrowseList;
    item?: BrowseItem;
    message?: string;
    is_error?: boolean;
  }

  export interface LoadResult {
    items: BrowseItem[];
    offset: number;
    list: BrowseList;
  }

  export interface BrowseOpts {
    hierarchy: string;
    item_key?: string;
    input?: string;
    zone_or_output_id?: string;
    pop_all?: boolean;
    pop_levels?: number;
    refresh_list?: boolean;
    set_display_offset?: number;
    multi_session_key?: string;
  }

  export default class RoonApiBrowse {
    constructor(core: RoonCore);
    browse(opts: BrowseOpts, cb: (error: string | false, body: BrowseResult) => void): void;
    load(
      opts: {
        hierarchy: string;
        level?: number;
        offset?: number;
        count?: number;
        set_display_offset?: number;
        multi_session_key?: string;
      },
      cb: (error: string | false, body: LoadResult) => void,
    ): void;
  }
}

declare module 'node-roon-api-status' {
  import type { RoonCore } from 'node-roon-api';
  export default class RoonApiStatus {
    constructor(roon: unknown);
    set_status(message: string, is_error: boolean): void;
  }
}

declare module 'node-roon-api-settings' {
  export default class RoonApiSettings {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    constructor(roon: unknown, opts: any);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    update_settings(settings: any): void;
  }
}
