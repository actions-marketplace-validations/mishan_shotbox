#!/usr/bin/env python3
"""A GTK 4 window, "dnd", with a list whose one row, on the left, can be
dragged onto the area on the right, for shotbox's own tests: it prints
what's dropped there."""

import gi

gi.require_version("Gdk", "4.0")
gi.require_version("Gtk", "4.0")
from gi.repository import Gdk, GLib, GObject, Gtk  # noqa: E402


def setup(_, item):
    row = Gtk.Label(height_request=200)
    source = Gtk.DragSource()
    source.connect("prepare", lambda *a: Gdk.ContentProvider.new_for_value(row.get_label()))
    row.add_controller(source)
    item.set_child(row)


rows = Gtk.SignalListItemFactory()
rows.connect("setup", setup)
rows.connect("bind", lambda _, item: item.get_child().set_label(item.get_item().get_string()))
area = Gtk.DrawingArea(width_request=200, height_request=200)
target = Gtk.DropTarget.new(GObject.TYPE_STRING, Gdk.DragAction.COPY)
target.connect("drop", lambda _, text, x, y: print("dropped", text, flush=True) or True)
area.add_controller(target)
box = Gtk.Box()
box.append(Gtk.ListView(model=Gtk.SingleSelection(model=Gtk.StringList(strings=["Row"])),
                        factory=rows, width_request=200))
box.append(area)
Gtk.Window(title="dnd", child=box).present()
GLib.MainLoop().run()
