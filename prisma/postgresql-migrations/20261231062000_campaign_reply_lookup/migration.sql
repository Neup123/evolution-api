-- Bounded sender/phone lookup and provider-replay checks on campaign-owned tables only.
CREATE INDEX campaigns_reply_sender_lookup ON campaigns.sends((payload->>'instanceId'), phone)
  WHERE payload->>'state' IN ('sent','delivered','read','replied') AND NULLIF(payload->>'messageId','') IS NOT NULL;
CREATE INDEX campaigns_reply_provider_lookup ON campaigns.replies(instance_id, message_id);
