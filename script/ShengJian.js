/*
声荐小助手（微信小程序 wxa25139b08fe6e2b6）免广告 / 畅听 / 鲜花

[rewrite_local]
^https?:\/\/xcx\.myinyun\.com:4438\/napi\/wx\/getUserDetail url script-response-body https://raw.githubusercontent.com/7452323/QuantumultX/main/script/ShengJian.js

[mitm]
hostname = xcx.myinyun.com
*/

let body = JSON.parse($response.body);
body.adCount = 9999;
body.hearCount = 999999;
body.flowerCount = 9999;
body.isLuckyUser = true;
$done({ body: JSON.stringify(body) });
