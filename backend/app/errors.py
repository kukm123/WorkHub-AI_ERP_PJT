"""오류 규약: 400 입력, 401 인증, 403 권한, 404 없음, 409 충돌·중복, 422 규칙 위반, 502 외부 오류.
구현 시점: Phase 0
"""


class AppError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def bad_request(msg, code="bad_request"): return AppError(400, code, msg)
def unauthorized(msg="인증이 필요합니다.", code="unauthorized"): return AppError(401, code, msg)
def forbidden(msg="권한이 없습니다.", code="forbidden"): return AppError(403, code, msg)
def not_found(msg="대상을 찾을 수 없습니다.", code="not_found"): return AppError(404, code, msg)
def conflict(msg, code="conflict"): return AppError(409, code, msg)
def unprocessable(msg, code="rule_violation"): return AppError(422, code, msg)
