"""Navigate built-in command routes through the Explorer disclosure in UI tests."""
from playwright.sync_api import expect


def expand_command_group(page):
    group = page.locator('#commandToggle')
    expect(group).to_be_visible()
    if group.get_attribute('aria-expanded') != 'true':
        group.click()
    expect(group).to_have_attribute('aria-expanded', 'true')
    expect(page.locator('#commandItems')).to_be_visible()
