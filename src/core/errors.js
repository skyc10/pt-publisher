/** 统一错误类型：带稳定的 code 与 CLI 退出码。 */
export class PtError extends Error {
  constructor(message, { code = 'E_PT', exitCode = 1, details, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'PtError';
    this.code = code;
    this.exitCode = exitCode;
    this.details = details;
  }
}

export class ConfigError extends PtError {
  constructor(message, details) {
    super(message, { code: 'E_CONFIG', exitCode: 2, details });
    this.name = 'ConfigError';
  }
}

export class SecretError extends PtError {
  constructor(message, details) {
    super(message, { code: 'E_SECRET', exitCode: 2, details });
    this.name = 'SecretError';
  }
}

export class ProfileError extends PtError {
  constructor(message, details) {
    super(message, { code: 'E_PROFILE', exitCode: 2, details });
    this.name = 'ProfileError';
  }
}

export class TorrentError extends PtError {
  constructor(message, details) {
    super(message, { code: 'E_TORRENT', exitCode: 2, details });
    this.name = 'TorrentError';
  }
}

export class HttpError extends PtError {
  constructor(message, { status, body, url, cause } = {}) {
    super(message, { code: 'E_HTTP', exitCode: 1, cause });
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
    this.url = url;
  }
}
