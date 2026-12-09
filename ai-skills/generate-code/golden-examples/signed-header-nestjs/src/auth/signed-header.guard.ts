// NestJS の Guard: 前段の署名つきの印を確かめ、アクションの requiredPermissions に照らす (#1634)。
// 生成元: harmony.json の techStack.auth (method = signedHeader・headerName・jwks) と、規約の role、各アクションの requiredPermissions
// 写し方: ai-skills/generate-code/templates/backend/typescript-nestjs/AUTH_SIGNED_HEADER.md
import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, Logger, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IdentityError, SignedHeaderVerifier, checkOriginAndHost, type Principal } from './signed-header';
import { isAllowed } from './permissions';

/** アクションの requiredPermissions (Controller のメソッドに付ける) */
export const REQUIRED_PERMISSIONS = 'requiredPermissions';
export const RequiredPermissions = (...permissions: string[]) => SetMetadata(REQUIRED_PERMISSIONS, permissions);

export interface SignedHeaderGuardOptions {
  /** techStack.auth.headerName (例: Tsunagi-Identity) */
  headerName: string;
  /** 規約の role を展開したもの (expandRoles) */
  rolePermissions: Map<string, Set<string>>;
  /** ブラウザからの横取りの守り (任意) */
  allowedOrigins?: string[];
  allowedHosts?: string[];
}

export const SIGNED_HEADER_OPTIONS = 'SIGNED_HEADER_OPTIONS';

type Req = { method: string; originalUrl?: string; url: string; headers: Record<string, string | string[] | undefined>; principal?: Principal };

@Injectable()
export class SignedHeaderGuard implements CanActivate {
  private readonly logger = new Logger(SignedHeaderGuard.name);

  constructor(
    private readonly verifier: SignedHeaderVerifier,
    private readonly reflector: Reflector,
    @Inject(SIGNED_HEADER_OPTIONS) private readonly options: SignedHeaderGuardOptions,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Req>();
    const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
    let principal: Principal;
    try {
      checkOriginAndHost({ origin: one(req.headers.origin), host: one(req.headers.host) }, { origins: this.options.allowedOrigins, hosts: this.options.allowedHosts });
      const token = one(req.headers[this.options.headerName.toLowerCase()]);
      principal = await this.verifier.verify(token, { method: req.method, path: (req.originalUrl ?? req.url).split('?')[0] });
    } catch (e) {
      // 理由は 401 の本文に出さない (確かめ方の手がかりを与えない)。ログには理由だけを残す (印の中身は出さない)
      if (e instanceof IdentityError) {
        this.logger.warn(`認証できませんでした: ${e.message} (${req.method} ${(req.originalUrl ?? req.url).split('?')[0]})`);
        throw new UnauthorizedException({ code: 'UNAUTHORIZED', message: '認証できませんでした' });
      }
      throw e;
    }
    req.principal = principal;
    const required = this.reflector.getAllAndOverride<string[]>(REQUIRED_PERMISSIONS, [ctx.getHandler(), ctx.getClass()]) ?? [];
    if (!isAllowed(principal, required, this.options.rolePermissions)) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'この操作をする権限がありません' });
    }
    return true;
  }
}
