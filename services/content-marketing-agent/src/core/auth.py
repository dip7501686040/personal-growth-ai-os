import json

class AuthError(Exception):
    pass


def verify_token(token: str, public_jwk: str) -> dict:
    # Keep this import inside the function.
    # Importing jwt also loads cryptography, which needs random numbers.
    # Cloudflare doesn't allow random numbers while the Worker is starting,
    # so a top-level import crashes it. By the first request, it's allowed.
    import jwt
    if not public_jwk:
        raise AuthError("no public key configured")
    try:
        key = jwt.PyJWK(json.loads(public_jwk), algorithm="ES256").key
        return jwt.decode(token, key, algorithms=["ES256"], audience="authenticated",
                          options={"require": ["exp", "sub", "aud"]})
    except (jwt.PyJWTError, ValueError) as error:
        raise AuthError(str(error)) from error