use std::mem::zeroed;

use windows_sys::Win32::NetworkManagement::IpHelper::GetNetworkConnectivityHint;
use windows_sys::Win32::Networking::WinSock::{
    NetworkConnectivityLevelHintConstrainedInternetAccess, NetworkConnectivityLevelHintInternetAccess,
    NetworkConnectivityLevelHintLocalAccess, NetworkConnectivityLevelHintNone,
};

use crate::platform::Connectivity;

/// What Windows shows next to the clock. Sends nothing.
#[allow(non_upper_case_globals)]
pub fn connectivity() -> Connectivity {
    let mut hint = unsafe { zeroed() };
    if unsafe { GetNetworkConnectivityHint(&mut hint) } != 0 {
        return Connectivity::Unknown;
    }
    match hint.ConnectivityLevel {
        NetworkConnectivityLevelHintNone => Connectivity::None,
        // Constrained: a Wi-Fi with a sign-in page that is still in the way.
        NetworkConnectivityLevelHintLocalAccess | NetworkConnectivityLevelHintConstrainedInternetAccess => {
            Connectivity::LocalOnly
        }
        NetworkConnectivityLevelHintInternetAccess => Connectivity::Internet,
        _ => Connectivity::Unknown,
    }
}
