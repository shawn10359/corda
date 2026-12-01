use http::{
    header::{
        CONTENT_SECURITY_POLICY, REFERRER_POLICY, STRICT_TRANSPORT_SECURITY,
        X_CONTENT_TYPE_OPTIONS, X_FRAME_OPTIONS,
    },
    HeaderName, HeaderValue,
};

/// Camera and microphone are omitted on purpose: a policy here overrides the Sumsub KYC
/// iframe's own `allow` and breaks onboarding.
const PERMISSIONS: &str = "accelerometer=(), bluetooth=(), geolocation=(), gyroscope=(), \
                           magnetometer=(), midi=(), payment=(), serial=(), usb=()";

pub fn security_headers() -> [(HeaderName, HeaderValue); 6] {
    [
        (
            STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=63072000; includeSubDomains"),
        ),
        (X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff")),
        (X_FRAME_OPTIONS, HeaderValue::from_static("DENY")),
        (
            CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("frame-ancestors 'none'"),
        ),
        (
            REFERRER_POLICY,
            HeaderValue::from_static("strict-origin-when-cross-origin"),
        ),
        (
            HeaderName::from_static("permissions-policy"),
            HeaderValue::from_static(PERMISSIONS),
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_header_is_present_and_lowercase() {
        let headers = security_headers();
        assert_eq!(headers.len(), 6);
        for (name, _) in &headers {
            assert_eq!(name.as_str(), name.as_str().to_lowercase());
        }
    }

    #[test]
    fn kyc_keeps_the_camera() {
        let (_, permissions) = security_headers()
            .into_iter()
            .find(|(name, _)| name.as_str() == "permissions-policy")
            .expect("permissions-policy is set");
        let value = permissions.to_str().expect("ascii");
        assert!(!value.contains("camera"), "would break the Sumsub iframe");
        assert!(
            !value.contains("microphone"),
            "would break the Sumsub iframe"
        );
    }
}
